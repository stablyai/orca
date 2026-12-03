import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'
import Database from '../sqlite/sync-database'
import {
  buildDeduplicatedAntigravityCandidates,
  type DecodedAntigravityMetadata
} from './antigravity-db-dedupe'
import {
  ANTIGRAVITY_LONG_CONTEXT_THRESHOLD_TOKENS,
  isConcreteAntigravityModel,
  normalizeAntigravityModelName
} from './antigravity-model-pricing'
import {
  decodeProtoFields,
  protoBytesAt,
  protoNestedAt,
  protoNumberAt,
  protoTextAt,
  protoTimestampMs,
  type ProtoFields
} from './antigravity-protobuf'
import type { AntigravityUsageParsedEvent } from './types'

const GENERATION_PAGE_ROWS = 4
const STEP_PAGE_ROWS = 64

export type AntigravityDbReadResult = {
  events: AntigravityUsageParsedEvent[]
  learnedModels: Map<number, string>
}

function pickPreferredModelName(candidates: readonly string[]): string {
  const concrete = candidates.filter(isConcreteAntigravityModel)
  if (concrete.length >= 2) {
    const moreSpecific = concrete.find((candidate) =>
      concrete.some((other) => other !== candidate && candidate.startsWith(`${other}-`))
    )
    if (moreSpecific) {
      return moreSpecific
    }
  }
  return concrete[0] ?? candidates.find((name) => name && !/^model[_-]/.test(name)) ?? ''
}

function decodeMetadataRow(bytes: Uint8Array, isStep: boolean): DecodedAntigravityMetadata | null {
  const root = decodeProtoFields(bytes)
  const data = isStep ? root : protoNestedAt(root, 1)
  if (!isStep && data.size === 0) {
    return null
  }
  const modelFields = isStep ? protoNestedAt(data, 24) : data
  const primaryUsageBytes = protoBytesAt(data, isStep ? 9 : 4)
  // Copy usage slices so the large row blob can be GC'd after decoding.
  const primaryUsage = primaryUsageBytes ? decodeProtoFields(primaryUsageBytes.slice()) : undefined
  const usages: ProtoFields[] = primaryUsage ? [primaryUsage] : []

  for (const retry of data.get(isStep ? 28 : 17) ?? []) {
    if (!(retry instanceof Uint8Array)) {
      continue
    }
    const retryUsageBytes = protoBytesAt(decodeProtoFields(retry), 2)
    if (retryUsageBytes) {
      usages.push(decodeProtoFields(retryUsageBytes.slice()))
    }
  }

  const nameCandidates = [
    normalizeAntigravityModelName(protoTextAt(modelFields, isStep ? 12 : 19)),
    normalizeAntigravityModelName(protoTextAt(modelFields, isStep ? 8 : 21))
  ].filter(Boolean)

  const modelId =
    protoNumberAt(modelFields, isStep ? 1 : 3) ||
    (primaryUsage ? protoNumberAt(primaryUsage, 1) : 0)

  const timestampMs = isStep
    ? (protoTimestampMs(protoNestedAt(data, 8)) ?? protoTimestampMs(protoNestedAt(data, 1)))
    : protoTimestampMs(protoNestedAt(protoNestedAt(data, 9), 4))

  return {
    model: pickPreferredModelName(nameCandidates),
    modelId,
    timestampMs,
    usages
  }
}

function toBlob(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null
}

async function readPagedMetadata(
  db: Database,
  sql: string,
  pageRows: number,
  isStep: boolean
): Promise<{ idx: number; entry: DecodedAntigravityMetadata }[]> {
  const stmt = db.prepare(sql)
  const entries: { idx: number; entry: DecodedAntigravityMetadata }[] = []
  let afterRowId = -1

  while (true) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Query selects fixed row_id, idx, and blob columns from SQLite.
    const rows = stmt.all(afterRowId, pageRows) as {
      row_id: number
      idx: unknown
      data: unknown
    }[]
    for (const row of rows) {
      const data = toBlob(row.data)
      if (!data || typeof row.idx !== 'number') {
        continue
      }
      const entry = decodeMetadataRow(data, isStep)
      if (entry) {
        entries.push({ idx: row.idx, entry })
      }
    }
    const lastRow = rows.at(-1)
    if (!lastRow || rows.length < pageRows) {
      break
    }
    afterRowId = lastRow.row_id
    await yieldToEventLoop()
  }

  return entries.sort((left, right) => left.idx - right.idx)
}

export async function readAntigravityConversationDatabase(options: {
  dbPath: string
  sessionId: string
  cwd: string | null
  fallbackTimestampMs: number
  knownModels?: ReadonlyMap<number, string>
}): Promise<AntigravityDbReadResult | null> {
  const db = new Database(options.dbPath, { readonly: true, fileMustExist: true, timeout: 100 })
  try {
    db.pragma('query_only = ON')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sqlite_master name column is always text.
    const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string
    }[]
    const tables = new Set(tableRows.map((row) => row.name))
    if (!tables.has('gen_metadata') && !tables.has('steps')) {
      return null
    }

    const generations = tables.has('gen_metadata')
      ? await readPagedMetadata(
          db,
          'SELECT rowid AS row_id, idx, data FROM gen_metadata WHERE rowid > ? ORDER BY rowid LIMIT ?',
          GENERATION_PAGE_ROWS,
          false
        )
      : []

    let trajectoryTimestampMs: number | null = null
    if (tables.has('trajectory_metadata_blob')) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: trajectory_metadata_blob stores protobuf bytes in data.
      const rows = db.prepare('SELECT data FROM trajectory_metadata_blob').all() as {
        data: unknown
      }[]
      for (const row of rows) {
        const blob = toBlob(row.data)
        if (!blob) {
          continue
        }
        trajectoryTimestampMs = protoTimestampMs(protoNestedAt(decodeProtoFields(blob), 2))
        if (trajectoryTimestampMs !== null) {
          break
        }
      }
    }

    const steps = tables.has('steps')
      ? await readPagedMetadata(
          db,
          'SELECT rowid AS row_id, idx, metadata AS data FROM steps WHERE rowid > ? ORDER BY rowid LIMIT ?',
          STEP_PAGE_ROWS,
          true
        )
      : []

    const fileLearnedModels = new Map<number, string>()
    const combinedModels = new Map<number, string>(options.knownModels)
    for (const { entry } of [...generations, ...steps]) {
      if (entry.modelId > 0 && isConcreteAntigravityModel(entry.model)) {
        const existingLocal = fileLearnedModels.get(entry.modelId)
        if (!existingLocal || entry.model.length > existingLocal.length) {
          fileLearnedModels.set(entry.modelId, entry.model)
        }
        const existingCombined = combinedModels.get(entry.modelId)
        if (!existingCombined || entry.model.length > existingCombined.length) {
          combinedModels.set(entry.modelId, entry.model)
        }
      }
    }

    const candidates = buildDeduplicatedAntigravityCandidates(
      generations,
      steps,
      trajectoryTimestampMs,
      options.fallbackTimestampMs,
      combinedModels
    )

    const events: AntigravityUsageParsedEvent[] = []
    for (const candidate of candidates) {
      const date = new Date(candidate.timestampMs)
      if (Number.isNaN(date.getTime())) {
        continue
      }
      const cachedInputTokens = candidate.cacheReadTokens + candidate.cacheWriteTokens
      const inputTokens = candidate.uncachedInputTokens + cachedInputTokens
      const outputTokens = candidate.outputTokens
      const totalTokens = inputTokens + outputTokens
      if (totalTokens <= 0) {
        continue
      }
      const isLongContext = inputTokens > ANTIGRAVITY_LONG_CONTEXT_THRESHOLD_TOKENS
      events.push({
        sessionId: options.sessionId,
        timestamp: date.toISOString(),
        model:
          candidate.model ||
          (candidate.modelId > 0 ? `antigravity-model-${candidate.modelId}` : null),
        cwd: options.cwd,
        inputTokens,
        cachedInputTokens,
        cacheWriteInputTokens: candidate.cacheWriteTokens,
        outputTokens,
        reasoningOutputTokens: candidate.reasoningOutputTokens,
        totalTokens,
        longContextInputTokens: isLongContext ? inputTokens : 0,
        longContextCachedInputTokens: isLongContext ? cachedInputTokens : 0,
        longContextCacheWriteInputTokens: isLongContext ? candidate.cacheWriteTokens : 0,
        longContextOutputTokens: isLongContext ? outputTokens : 0
      })
    }

    return { events, learnedModels: fileLearnedModels }
  } finally {
    db.close()
  }
}
