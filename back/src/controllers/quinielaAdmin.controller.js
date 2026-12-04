import mongoose from 'mongoose';
import { Jornada, Pronostico } from '../models/Quiniela.js';
import { partidoAbiertoParaPronosticar } from '../utils/quinielaCierre.js';

// 📅 ¿El valor es una fecha válida?
function esFechaValida(valor) {
  const fecha = valor instanceof Date ? valor : new Date(valor);
  return !Number.isNaN(fecha.getTime());
}

// 👑 LISTAR JORNADAS
export const listarJornadas = async (req, res) => {
  try {
    const jornadas = await Jornada.find().sort({ activa: -1, createdAt: -1 });

    res.json(jornadas.map((j) => formatJornadaAdmin(j)));
  } catch (err) {
    console.error('Error en listarJornadas (quiniela admin):', err);
    res.status(500).json({ error: 'Error al listar las jornadas' });
  }
};

// 👑 CREAR JORNADA (con sus partidos)
export const crearJornada = async (req, res) => {
  try {
    const { nombre, activa, partidos } = req.body;

    // 🧪 Validación de entrada
    const errors = [];

    if (!nombre || !String(nombre).trim()) {
      errors.push({ field: 'nombre', message: 'nombre es requerido' });
    }

    if (!Array.isArray(partidos)) {
      errors.push({ field: 'partidos', message: 'partidos debe ser un array' });
    } else {
      partidos.forEach((p, i) => {
        if (!p?.local || !String(p.local).trim()) {
          errors.push({ field: `partidos.${i}.local`, message: 'local es requerido' });
        }
        if (!p?.visitante || !String(p.visitante).trim()) {
          errors.push({ field: `partidos.${i}.visitante`, message: 'visitante es requerido' });
        }
        // horario es canónico; se acepta `fechaInicio` como alias
        const horario = p?.horario ?? p?.fechaInicio;
        if (!horario) {
          errors.push({ field: `partidos.${i}.horario`, message: 'horario es requerido' });
        } else if (!esFechaValida(horario)) {
          errors.push({ field: `partidos.${i}.horario`, message: 'horario no es una fecha válida' });
        }
        if (p?.resultadoOficial) {
          if (
            !Number.isInteger(p.resultadoOficial.golesLocal) ||
            !Number.isInteger(p.resultadoOficial.golesVisita) ||
            p.resultadoOficial.golesLocal < 0 ||
            p.resultadoOficial.golesVisita < 0
          ) {
            errors.push({
              field: `partidos.${i}.resultadoOficial`,
              message: 'resultadoOficial debe ser un marcador válido (golesLocal y golesVisita enteros >= 0)'
            });
          }
        }
      });
    }

    if (errors.length > 0) {
      return res.status(422).json({ error: 'Validation failed', details: errors });
    }

    const activar = activa === true;

    // 🏆 Múltiples activas: al activar una no se desactiva la vigente
    // (pueden tenerse varias quinielas activas al mismo tiempo).

    const jornada = await Jornada.create({
      nombre: String(nombre).trim(),
      activa: activar,
      partidos: partidos.map((p) => ({
        local: String(p.local).trim(),
        visitante: String(p.visitante).trim(),
        horario: new Date(p.horario ?? p.fechaInicio),
        resultadoOficial: p?.resultadoOficial
          ? {
              golesLocal: Number(p.resultadoOficial.golesLocal),
              golesVisita: Number(p.resultadoOficial.golesVisita)
            }
          : undefined
      }))
    });

    res.status(201).json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Ya hay una jornada activa' });
    }
    console.error('Error en crearJornada (quiniela admin):', err);
    res.status(500).json({ error: 'Error al crear la jornada' });
  }
};

// 👑 AGREGAR PARTIDO A UNA JORNADA EXISTENTE
// Funciona en CUALQUIER momento: no exige jornada inactiva, ni primer partido en futuro,
// ni ausencia de resultados previos. NO toca partidos existentes, NO toca Pronostico,
// NO toca estadoPago, NO resetea recepcionAbierta. `horario` canónico; alias `fechaInicio`.
export const agregarPartido = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { local, visitante } = req.body;
    const horario = req.body?.horario ?? req.body?.fechaInicio;

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    // 🧪 Validación de entrada
    const errors = [];

    if (!local || !String(local).trim()) {
      errors.push({ field: 'local', message: 'local es requerido' });
    }

    if (!visitante || !String(visitante).trim()) {
      errors.push({ field: 'visitante', message: 'visitante es requerido' });
    }

    if (!horario) {
      errors.push({ field: 'horario', message: 'horario es requerido' });
    } else if (!esFechaValida(horario)) {
      errors.push({ field: 'horario', message: 'horario no es una fecha válida' });
    }

    if (errors.length > 0) {
      return res.status(422).json({ error: 'Validation failed', details: errors });
    }

    // ⚽ Se agrega el nuevo partido al arreglo de la jornada (sin resultado aún)
    //    _id nuevo generado por Mongoose; NO se modifican partidos previos ni Pronosticos.
    jornada.partidos.push({
      local: String(local).trim(),
      visitante: String(visitante).trim(),
      horario: new Date(horario),
      cerrado: false
    });

    await jornada.save();

    res.json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en agregarPartido (quiniela admin):', err);
    res.status(500).json({ error: 'Error al agregar el partido' });
  }
};

// 👑 ACTIVAR JORNADA
export const activarJornada = async (req, res) => {
  try {
    const { jornadaId } = req.params;

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    // 🏆 Múltiples activas: se activa junto con las demás (sin desactivarlas)
    jornada.activa = true;
    await jornada.save();

    res.json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Ya hay una jornada activa' });
    }
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en activarJornada (quiniela admin):', err);
    res.status(500).json({ error: 'Error al activar la jornada' });
  }
};

// 👑 PUBLICAR RESULTADO OFICIAL de un partido
export const publicarResultado = async (req, res) => {
  try {
    const { jornadaId, partidoId } = req.params;
    const { resultadoOficial } = req.body;

    if (!mongoose.isValidObjectId(jornadaId) || !mongoose.isValidObjectId(partidoId)) {
      return res.status(400).json({ error: 'ID de jornada o de partido inválido' });
    }

    // ✅ `0` es entero válido >= 0. `typeof number`, `Number.isInteger`, `>= 0`. NO `!golesLocal`.
    //    `resultadoOficial` debe ser objeto {golesLocal, golesVisita}; `0-0`, `1-0`, `0-2` OK. No payload vacío.
    const esGolesValido = (valor) =>
      typeof valor === 'number' && Number.isInteger(valor) && valor >= 0;

    const esMarcadorValido =
      resultadoOficial !== null &&
      typeof resultadoOficial === 'object' &&
      !Array.isArray(resultadoOficial) &&
      esGolesValido(resultadoOficial.golesLocal) &&
      esGolesValido(resultadoOficial.golesVisita);

    if (!esMarcadorValido) {
      return res.status(422).json({
        error: 'Validation failed',
        details: [
          {
            field: 'resultadoOficial',
            message:
              'resultadoOficial debe ser un marcador válido (golesLocal y golesVisita enteros >= 0)'
          }
        ]
      });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    // ⚽ El partido debe pertenecer a esa jornada
    const partido = jornada.partidos.id(partidoId);

    if (!partido) {
      return res.status(404).json({
        error: 'El partido no pertenece a la jornada',
        partidoId
      });
    }

    // 🏁 Se publica el marcador oficial exacto (goles local vs visita)
    partido.resultadoOficial = {
      golesLocal: resultadoOficial.golesLocal,
      golesVisita: resultadoOficial.golesVisita
    };
    await jornada.save();

    res.json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en publicarResultado (quiniela admin):', err);
    res.status(500).json({ error: 'Error al publicar el resultado' });
  }
};

// 👑 EDITAR JORNADA (nombre, fechas/horarios de partidos y estado activa)
export const editarJornada = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { nombre, activa, partidos } = req.body || {};

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    const errors = [];

    if (nombre !== undefined) {
      if (!String(nombre).trim()) {
        errors.push({ field: 'nombre', message: 'nombre no puede quedar vacío' });
      }
    }

    if (activa !== undefined && typeof activa !== 'boolean') {
      errors.push({ field: 'activa', message: 'activa debe ser booleano' });
    }

    // 🔓 Interruptor manual de recepción (admin)
    const { recepcionAbierta, picksVisibles } = req.body || {};
    if (recepcionAbierta !== undefined && typeof recepcionAbierta !== 'boolean') {
      errors.push({ field: 'recepcionAbierta', message: 'recepcionAbierta debe ser booleano' });
    }

    // 👁️ Interruptor manual de visibilidad de pronósticos ajenos (admin); separado de recepcionAbierta
    if (picksVisibles !== undefined && typeof picksVisibles !== 'boolean') {
      errors.push({ field: 'picksVisibles', message: 'picksVisibles debe ser booleano' });
    }

    let partidosUpdates = null;
    if (partidos !== undefined) {
      if (!Array.isArray(partidos)) {
        errors.push({ field: 'partidos', message: 'partidos debe ser un array' });
      } else {
        partidosUpdates = partidos;
        partidos.forEach((p, i) => {
          const pid = p?.id || p?._id || p?.partidoId;
          if (!pid || !mongoose.isValidObjectId(pid)) {
            errors.push({ field: `partidos.${i}.id`, message: 'id de partido inválido' });
            return;
          }

          const partidoDoc = jornada.partidos.id(pid);
          if (!partidoDoc) {
            errors.push({ field: `partidos.${i}.id`, message: 'el partido no pertenece a la jornada' });
            return;
          }

          // horario canónico; alias `fechaInicio`
          const horario = p.horario ?? p.fechaInicio;
          if (horario !== undefined) {
            if (!horario || !esFechaValida(horario)) {
              errors.push({ field: `partidos.${i}.horario`, message: 'horario no es una fecha válida' });
            }
          }

          if (p.local !== undefined && !String(p.local).trim()) {
            errors.push({ field: `partidos.${i}.local`, message: 'local no puede quedar vacío' });
          }

          if (p.visitante !== undefined && !String(p.visitante).trim()) {
            errors.push({ field: `partidos.${i}.visitante`, message: 'visitante no puede quedar vacío' });
          }
        });
      }
    }

    if (
      nombre === undefined &&
      activa === undefined &&
      partidos === undefined &&
      recepcionAbierta === undefined &&
      picksVisibles === undefined
    ) {
      errors.push({ field: 'body', message: 'No hay cambios para aplicar' });
    }

    if (errors.length > 0) {
      return res.status(422).json({ error: 'Validation failed', details: errors });
    }

    if (nombre !== undefined) {
      jornada.nombre = String(nombre).trim();
    }

    if (Array.isArray(partidosUpdates)) {
      partidosUpdates.forEach((p) => {
        const pid = p?.id || p?._id || p?.partidoId;
        const partidoDoc = jornada.partidos.id(pid);
        if (!partidoDoc) return;

        if (p.local !== undefined) partidoDoc.local = String(p.local).trim();
        if (p.visitante !== undefined) partidoDoc.visitante = String(p.visitante).trim();
        const horario = p.horario ?? p.fechaInicio;
        if (horario !== undefined) partidoDoc.horario = new Date(horario);
      });
    }

    if (activa === true) {
      jornada.activa = true;
    } else if (activa === false) {
      jornada.activa = false;
    }

    // 🔓 Interruptor manual de recepción + sincronización de visibilidad
    if (recepcionAbierta !== undefined) {
      jornada.recepcionAbierta = recepcionAbierta;

      // 👁️ Si NO viene `picksVisibles` explícito:
      //    cerrar recepción (recepcionAbierta=false) ⇒ picksVisibles=true
      //    reabrir recepción (recepcionAbierta=true)  ⇒ picksVisibles=false
      if (picksVisibles === undefined) {
        jornada.picksVisibles = !recepcionAbierta;
      }
    }

    // 👁️ `picksVisibles` explícito SOBREESCRIBE la sincronización (no afecta recepción/puntos)
    if (picksVisibles !== undefined) {
      jornada.picksVisibles = picksVisibles;
    }

    await jornada.save();

    res.json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Ya hay una jornada activa' });
    }
    console.error('Error en editarJornada (quiniela admin):', err);
    res.status(500).json({ error: 'Error al editar la jornada' });
  }
};

// 👑 ACTUALIZAR PREMIO ACUMULADO (BOLSA) DE UNA JORNADA
export const actualizarPremio = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { premio } = req.body;

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const valor = Number(premio);

    if (!Number.isFinite(valor) || valor < 0) {
      return res.status(422).json({
        error: 'Validation failed',
        details: [{ field: 'premio', message: 'premio debe ser un número >= 0' }]
      });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    jornada.premio = valor;
    await jornada.save();

    res.json({
      success: true,
      message: 'Premio actualizado',
      premio: jornada.premio
    });
  } catch (err) {
    console.error('Error en actualizarPremio (quiniela admin):', err);
    res.status(500).json({ error: 'Error al actualizar el premio' });
  }
};

// 👑 ELIMINAR JORNADA
// También borra los pronósticos de sus partidos para no dejar huérfanos.
export const eliminarJornada = async (req, res) => {
  try {
    const { jornadaId } = req.params;

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    // 🧹 Pronósticos de los partidos de esta jornada
    const partidoIds = jornada.partidos.map((p) => p._id);
    const pronosticos = await Pronostico.deleteMany({ partidoId: { $in: partidoIds } });

    await Jornada.deleteOne({ _id: jornadaId });

    res.json({
      success: true,
      message: 'Jornada eliminada',
      pronosticosEliminados: pronosticos.deletedCount
    });
  } catch (err) {
    console.error('Error en eliminarJornada (quiniela admin):', err);
    res.status(500).json({ error: 'Error al eliminar la jornada' });
  }
};

// 👑 EDITAR PARTIDO (corregir local / visitante / horario + cierre manual `cerrado`)
export const editarPartido = async (req, res) => {
  try {
    const { jornadaId, partidoId } = req.params;
    const { local, visitante, cerrado } = req.body;
    // horario canónico; alias `fechaInicio`
    const horario = req.body?.horario ?? req.body?.fechaInicio;

    if (!mongoose.isValidObjectId(jornadaId) || !mongoose.isValidObjectId(partidoId)) {
      return res.status(400).json({ error: 'ID de jornada o de partido inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    const partido = jornada.partidos.id(partidoId);

    if (!partido) {
      return res.status(404).json({
        error: 'El partido no pertenece a la jornada',
        partidoId
      });
    }

    // 🧪 Solo se modifican los campos que vienen en el body
    const errors = [];

    if (local !== undefined) {
      if (!String(local).trim()) {
        errors.push({ field: 'local', message: 'local no puede quedar vacío' });
      } else {
        partido.local = String(local).trim();
      }
    }

    if (visitante !== undefined) {
      if (!String(visitante).trim()) {
        errors.push({ field: 'visitante', message: 'visitante no puede quedar vacío' });
      } else {
        partido.visitante = String(visitante).trim();
      }
    }

    if (horario !== undefined) {
      if (!horario) {
        errors.push({ field: 'horario', message: 'horario no puede quedar vacío' });
      } else if (!esFechaValida(horario)) {
        errors.push({ field: 'horario', message: 'horario no es una fecha válida' });
      } else {
        partido.horario = new Date(horario);
      }
    }

    // ⛔ Cierre manual por partido
    if (cerrado !== undefined) {
      if (typeof cerrado !== 'boolean') {
        errors.push({ field: 'cerrado', message: 'cerrado debe ser booleano' });
      } else {
        partido.cerrado = cerrado;
      }
    }

    if (errors.length > 0) {
      return res.status(422).json({ error: 'Validation failed', details: errors });
    }

    await jornada.save();

    res.json(formatJornadaAdmin(jornada));
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en editarPartido (quiniela admin):', err);
    res.status(500).json({ error: 'Error al editar el partido' });
  }
};

// 👑 ELIMINAR PARTIDO
// También borra los pronósticos de ese partido.
export const eliminarPartido = async (req, res) => {
  try {
    const { jornadaId, partidoId } = req.params;

    if (!mongoose.isValidObjectId(jornadaId) || !mongoose.isValidObjectId(partidoId)) {
      return res.status(400).json({ error: 'ID de jornada o de partido inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada', id: jornadaId });
    }

    const partido = jornada.partidos.id(partidoId);

    if (!partido) {
      return res.status(404).json({
        error: 'El partido no pertenece a la jornada',
        partidoId
      });
    }

    // 🧹 Pronósticos de ese partido
    const pronosticos = await Pronostico.deleteMany({ partidoId: partido._id });

    jornada.partidos.pull(partido._id);
    await jornada.save();

    res.json({
      success: true,
      message: 'Partido eliminado',
      pronosticosEliminados: pronosticos.deletedCount
    });
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({
        field: e.path,
        message: e.message
      }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en eliminarPartido (quiniela admin):', err);
    res.status(500).json({ error: 'Error al eliminar el partido' });
  }
};

// 📊 Prioridad de estado para agrupar participantes en la vista de admin
// (RECHAZADO > PENDIENTE > APROBADO): así los rechazados siempre aparecen
// como tal, sin depender del orden en que lleguen los pronósticos.
const ORDEN_ESTADO = { RECHAZADO: 2, PENDIENTE: 1, APROBADO: 0 };

// 👑 LISTAR PARTICIPANTES DE UNA JORNADA (con estado de pago)
export const listarParticipantes = async (req, res) => {
  try {
    const { jornadaId } = req.params;

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada' });
    }

    const ids = jornada.partidos.map((p) => p._id);

    const pronosticos = await Pronostico.find({ partidoId: { $in: ids } }).lean();

    // 🗂️ Agrupar pronósticos por persona (identidad)
    const participantesMap = new Map();

    for (const p of pronosticos) {
      const key = `${p.userId ?? 'anon'}:${p.aliasKey ?? p.alias ?? ''}`;

      if (!participantesMap.has(key)) {
        participantesMap.set(key, {
          userId: p.userId ?? null,
          alias: p.alias ?? null,
          aliasKey: p.aliasKey ?? null,
          estadoPago: p.estadoPago || 'PENDIENTE',
          pronosticos: []
        });
      }

      const participante = participantesMap.get(key);

      // ⚽ Equipos del partido (para armar el pronóstico con contexto de equipos)
      const partidoDe = jornada.partidos.find(
        (partido) => partido._id.toString() === p.partidoId.toString()
      );

      participante.pronosticos.push({
        pronosticoId: p._id.toString(),
        partidoId: p.partidoId.toString(),
        golesLocal: p.golesLocal,
        golesVisita: p.golesVisita,
        local: partidoDe?.local || null,
        visitante: partidoDe?.visitante || null,
        enviado: p.enviado === true,
        estadoPago: p.estadoPago || 'PENDIENTE'
      });

      // 📊 Estado del participante = el "peor" entre sus pronósticos
      const est = p.estadoPago || 'PENDIENTE';

      if ((ORDEN_ESTADO[est] ?? 0) > (ORDEN_ESTADO[participante.estadoPago] ?? 0)) {
        participante.estadoPago = est;
      }
    }

    const participantes = Array.from(participantesMap.values());

    res.json({
      success: true,
      jornadaId,
      participantes
    });
  } catch (err) {
    console.error('Error en listarParticipantes (quiniela admin):', err);
    res.status(500).json({ error: 'Error al listar los participantes' });
  }
};

// 👑 APROBAR / RECHAZAR PARTICIPANTE (estado de pago)
export const aprobarParticipante = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { userId, aliasKey, estado } = req.body;

    const estadosValidos = ['APROBADO', 'RECHAZADO'];

    if (!estadosValidos.includes(estado)) {
      return res.status(422).json({
        error: 'Validation failed',
        details: [{ field: 'estado', message: "estado debe ser 'APROBADO' o 'RECHAZADO'" }]
      });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada' });
    }

    const ids = jornada.partidos.map((p) => p._id);

    const filtro = { partidoId: { $in: ids } };

    if (userId) {
      filtro.userId = userId;
    }

    if (aliasKey) {
      filtro.aliasKey = aliasKey;
    }

    if (!userId && !aliasKey) {
      // 🪪 Registro "Anónimo": pronósticos sin userId ni aliasKey de la jornada.
      //    Se actúa sobre ellos porque son la identidad del grupo mostrado como "Anónimo".
      filtro.userId = null;
      filtro.aliasKey = null;
    }

    const result = await Pronostico.updateMany(filtro, { $set: { estadoPago: estado } });

    res.json({
      success: true,
      message: `Participante ${estado}`,
      actualizados: result.modifiedCount
    });
  } catch (err) {
    console.error('Error en aprobarParticipante (quiniela admin):', err);
    res.status(500).json({ error: 'Error al actualizar el estado del participante' });
  }
};

// ════════════════════════════════════════════════════════════════════════════
// 🚧 TEMPORAL ADMIN — EDITAR PRONÓSTICO DE UN PARTICIPANTE
//    Bloque agregado SOLO para corregir pronósticos enviados por error
//    (p. ej. 0-0 accidental). `verifyToken` + `isAdmin` en la ruta.
//    Edita ÚNICAMENTE `golesLocal` / `golesVisita`.
//    Conserva `_id`, `partidoId`, `userId`, `alias`, `aliasKey`, `estadoPago`, `enviado`.
//    No crea picks (no upsert), no toca `resultadoOficial`, no recalcula/persiste puntos
//    (`listarPosiciones` / `listarParticipantes` los recalculan al recargar).
//    Para retirar: borrar este bloque + ruta + service + UI marcada TEMPORAL ADMIN.
// ════════════════════════════════════════════════════════════════════════════
export const editarPronosticoParticipante = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { partidoId, userId, aliasKey, golesLocal, golesVisita, pronosticoId } = req.body || {};

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }
    if (!partidoId || !mongoose.isValidObjectId(partidoId)) {
      return res.status(400).json({ error: 'partidoId debe ser un ObjectId válido' });
    }
    if (pronosticoId !== undefined && pronosticoId !== null && !mongoose.isValidObjectId(pronosticoId)) {
      return res.status(400).json({ error: 'pronosticoId debe ser un ObjectId válido' });
    }

    // 🧪 Solo enteros >= 0; NO se coacciona `null`, '', strings numéricos, negativos ni no enteros.
    if (!Number.isInteger(golesLocal) || golesLocal < 0) {
      return res.status(422).json({
        error: 'Validation failed',
        details: [{ field: 'golesLocal', message: 'golesLocal debe ser un entero >= 0' }]
      });
    }
    if (!Number.isInteger(golesVisita) || golesVisita < 0) {
      return res.status(422).json({
        error: 'Validation failed',
        details: [{ field: 'golesVisita', message: 'golesVisita debe ser un entero >= 0' }]
      });
    }

    const jornada = await Jornada.findById(jornadaId);
    if (!jornada) return res.status(404).json({ error: 'Jornada no encontrada' });

    const ids = jornada.partidos.map((p) => p._id);
    const partido = jornada.partidos.id(partidoId);
    if (!partido) {
      return res.status(404).json({ error: 'El partido no pertenece a la jornada', partidoId });
    }

    // 🪪 Identidad EXACTA igual que eliminarParticipante/listarPosiciones:
    //    jornada + `partidoId` + `userId` + `aliasKey` (minúsculas). No se busca por `alias` visible.
    const userIdRaw = userId === undefined || userId === null || userId === '' ? null : userId.toString();
    let userIdFiltro = null;
    if (userIdRaw) {
      if (!mongoose.isValidObjectId(userIdRaw)) return res.status(400).json({ error: 'userId inválido', userId });
      userIdFiltro = new mongoose.Types.ObjectId(userIdRaw);
    }
    const aliasKeyFiltro =
      aliasKey === undefined || aliasKey === null ? null : String(aliasKey).trim().toLowerCase();

    // 🔒 Scope a ESTA jornada + ESTE partido; no toca a otro con el mismo nombre/alias.
    const filtro = {
      partidoId: partido._id,
      userId: userIdFiltro,
      aliasKey: aliasKeyFiltro
    };
    if (pronosticoId) filtro._id = new mongoose.Types.ObjectId(pronosticoId.toString());

    const pronostico = await Pronostico.findOne(filtro).lean();
    if (!pronostico) {
      return res.status(404).json({
        error: 'Pronóstico no encontrado para ese participante, partido y jornada',
        jornadaId, partidoId, userId: userId ?? null, aliasKey: aliasKey ?? null
      });
    }

    // Guardia extra: el `_id` encontrado debe pertenecer a un partido de ESTA jornada.
    const partidoEnJornada = ids.some((id) => id.toString() === pronostico.partidoId.toString());
    if (!partidoEnJornada) return res.status(404).json({ error: 'Pronóstico no pertenece a la jornada' });

    // ✏️ SOLO goles; `$set` no incluye identidad/pago/enviado. Sin `$setOnInsert`. Sin upsert.
    const update = await Pronostico.updateOne(
      { _id: pronostico._id },
      { $set: { golesLocal, golesVisita } },
      { runValidators: true }
    );

    const actualizado = await Pronostico.findById(pronostico._id).lean();

    res.json({
      success: true,
      // 🚧 TEMPORAL ADMIN
      temporal: true,
      matchedCount: update.matchedCount,
      modifiedCount: update.modifiedCount,
      pronostico: {
        id: actualizado._id.toString(),
        pronosticoId: actualizado._id.toString(),
        partidoId: actualizado.partidoId.toString(),
        userId: actualizado.userId ? actualizado.userId.toString() : null,
        alias: actualizado.alias ?? null,
        aliasKey: actualizado.aliasKey ?? null,
        golesLocal: actualizado.golesLocal,
        golesVisita: actualizado.golesVisita,
        enviado: actualizado.enviado === true,
        estadoPago: actualizado.estadoPago || 'PENDIENTE',
        actualizadoEn: actualizado.updatedAt
      }
    });
  } catch (err) {
    if (err.name === 'ValidationError') {
      const details = Object.values(err.errors).map((e) => ({ field: e.path, message: e.message }));
      return res.status(422).json({ error: 'Validation failed', details });
    }
    console.error('Error en editarPronosticoParticipante (quiniela admin):', err);
    res.status(500).json({ error: 'Error al editar el pronóstico del participante' });
  }
};

// 👑 ELIMINAR PARTICIPANTE DE UNA JORNADA (borra sus pronósticos)
export const eliminarParticipante = async (req, res) => {
  try {
    const { jornadaId } = req.params;
    const { userId, aliasKey } = req.body || {};

    if (!mongoose.isValidObjectId(jornadaId)) {
      return res.status(400).json({ error: 'ID de jornada inválido' });
    }

    const jornada = await Jornada.findById(jornadaId);

    if (!jornada) {
      return res.status(404).json({ error: 'Jornada no encontrada' });
    }

    const ids = jornada.partidos.map((p) => p._id);

    // 🪪 Identidad EXACTA de la tabla: jornada + userId + aliasKey (aliasKey normalizado minúsculas).
    //    `partidoId` limita SIEMPRE a ESTA jornada. No se borra por `alias` (nombre visible):
    //    dos personas con el mismo nombre tienen `userId`/`aliasKey` distintos y no se tocan.
    const userIdRaw = userId === undefined || userId === null || userId === '' ? null : userId.toString();
    let userIdFiltro = null;

    if (userIdRaw) {
      if (!mongoose.isValidObjectId(userIdRaw)) {
        return res.status(400).json({ error: 'userId inválido', userId });
      }
      userIdFiltro = new mongoose.Types.ObjectId(userIdRaw);
    }

    const aliasKeyFiltro =
      aliasKey === undefined || aliasKey === null
        ? null
        : String(aliasKey).trim().toLowerCase();

    // 👤 Autenticado: userId exacto. Anónimo: userId null + aliasKey exacto. Sin identidad: Anónimo nulo.
    const filtro = {
      partidoId: { $in: ids },
      userId: userIdFiltro,
      aliasKey: aliasKeyFiltro
    };

    const result = await Pronostico.deleteMany(filtro);

    res.json({
      success: true,
      message: 'Participante eliminado',
      eliminados: result.deletedCount
    });
  } catch (err) {
    console.error('Error en eliminarParticipante (quiniela admin):', err);
    res.status(500).json({ error: 'Error al eliminar el participante' });
  }
};

// 🔥 FORMAT (misma forma que la vista pública, para reutilizar el modelo)
function formatJornadaAdmin(doc) {
  return {
    id: doc._id.toString(),
    nombre: doc.nombre,
    activa: doc.activa,
    premio: doc.premio ?? 0,
    recepcionAbierta: doc.recepcionAbierta !== false,
    picksVisibles: doc.picksVisibles === true,
    partidos: doc.partidos.map((p) => ({
      id: p._id.toString(),
      local: p.local,
      visitante: p.visitante,
      horario: p.horario,
      fechaInicio: p.horario, // 🏷️ alias de horario (campo canónico: horario)
      cerrado: p.cerrado === true,
      puedePronosticar: partidoAbiertoParaPronosticar(p, doc),
      resultadoOficial: p.resultadoOficial,
      miPronostico: null
    })),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  };
}
