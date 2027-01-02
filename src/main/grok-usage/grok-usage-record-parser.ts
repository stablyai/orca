import { createReadStream } from 'node:fs'
import { extractString } from '#shared/text/trimmed-string'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { readTranscriptLines } from '../native-chat/transcript-streaming/transcript-stream-lines'
import type { GrokTurn } from './types'

type Fields = Record<string, unknown>

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function iso(value: unknown): string | null {
  const ms =
    typeof value === 'number'
      ? value < 1e11
        ? value * 1000
        : value
      : typeof value === 'string'
        ? Date.parse(value)
        : Number.NaN
  const date = new Date(ms)
  return ms > 0 && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function promptId(record: Fields | null): string | null {
  return (
    extractString(record?.promptId) ??
    extractString(record?.prompt_id) ??
    extractString(record?.turnId)
  )
}

function modelId(record: Fields | null): string | null {
  return (
    extractString(record?.primaryModelId) ??
    extractString(record?.modelId) ??
    extractString(record?.model_id) ??
    extractString(record?.model)
  )
}

function turnFromUsage(
  usage: Fields,
  timestamp: string,
  fallbackModel: string | null
): GrokTurn | null {
  const inputTokens = tokens(usage.inputTokens)
  const outputTokens = tokens(usage.outputTokens)
  const totalTokens = tokens(usage.totalTokens) || inputTokens + outputTokens
  if (
    !totalTokens ||
    !Number.isSafeInteger(totalTokens) ||
    inputTokens + outputTokens > totalTokens
  ) {
    return null
  }
  // modelUsage describes these same tokens. A single key identifies the billed model.
  const models = Object.keys(asRecord(usage.modelUsage) ?? {})
  const cachedInputTokens = Math.min(inputTokens, tokens(usage.cachedReadTokens))
  return {
    timestamp,
    model: models.length === 1 ? extractString(models[0]) : (modelId(usage) ?? fallbackModel),
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens: Math.min(
      inputTokens - cachedInputTokens,
      tokens(usage.cacheCreationTokens)
    ),
    outputTokens,
    reasoningOutputTokens: Math.min(outputTokens, tokens(usage.reasoningTokens)),
    totalTokens
  }
}

function parseUpdate(line: string, sessionId: string) {
  const entry = parseJsonObject(line)
  const params = asRecord(entry?.params)
  const update = asRecord(params?.update)
  if (!entry || !params || !update || (params.sessionId && params.sessionId !== sessionId)) {
    return null
  }
  const meta = asRecord(params._meta)
  const updateMeta = asRecord(update._meta)
  const kind = update.sessionUpdate
  const id =
    promptId(update) ??
    promptId(meta) ??
    promptId(params) ??
    promptId(updateMeta) ??
    promptId(entry)
  return {
    id,
    kind,
    usage: asRecord(update.usage),
    model: modelId(update) ?? modelId(meta) ?? modelId(updateMeta),
    timestamp: entry.timestamp ?? meta?.agentTimestampMs ?? update.timestamp,
    replay: meta?.isReplay === true
  }
}

type Snapshot = { turn: GrokTurn; completed: boolean }

export async function readGrokUpdates(path: string, sessionId: string): Promise<GrokTurn[]> {
  const snapshots = new Map<string | number, Snapshot>()
  const completedPromptIds = new Set<string>()
  let ordinal = 0
  let active: string | number = ordinal
  let model: string | null = null
  for await (const line of readTranscriptLines(createReadStream(path))) {
    const frame = parseUpdate(line, sessionId)
    if (!frame) {
      continue
    }
    const { id, kind, usage } = frame
    // eventId can recur across turns. Capture prompt context even on rows without usage.
    const completed = kind === 'turn_completed'
    const starts = kind === 'turn_started' || kind === 'user_message_chunk'
    const late = id !== null && id !== active && (snapshots.has(id) || completedPromptIds.has(id))
    if (!late) {
      model = frame.model ?? model
    }
    if (starts && !id && snapshots.has(active)) {
      active = ++ordinal
    } else if (id && !late) {
      if (typeof active === 'number' && !starts) {
        const pending = snapshots.get(active)
        if (pending && !pending.completed) {
          snapshots.set(id, pending)
          snapshots.delete(active)
        }
      }
      active = id
    }
    const key = id ?? active
    const previous = snapshots.get(key)
    // A completion can close the last streamed snapshot without repeating its usage.
    if (completed) {
      if (typeof key === 'string') {
        completedPromptIds.add(key)
      }
      if (previous) {
        previous.completed = true
      }
      if (!late) {
        active = ++ordinal
      }
    }
    if (!usage || kind === 'response_completed') {
      continue
    }
    const timestamp = iso(frame.timestamp)
    if (!timestamp) {
      continue
    }
    const turn = turnFromUsage(usage, timestamp, frame.model ?? previous?.turn.model ?? model)
    if (
      !turn ||
      (previous?.completed && !completed && turn.totalTokens <= previous.turn.totalTokens)
    ) {
      continue
    }
    if (
      previous &&
      (frame.replay || (!completed && turn.totalTokens < previous.turn.totalTokens))
    ) {
      continue
    }
    snapshots.set(key, { turn, completed: completed || previous?.completed === true })
  }
  return Array.from(snapshots.values(), ({ turn }) => turn)
}

function detailCoverage(turns: GrokTurn[]): number[] {
  let split = 0
  let models = 0
  let reads = 0
  let writes = 0
  let reasoning = 0
  for (const turn of turns) {
    split += Number(turn.inputTokens + turn.outputTokens > 0)
    models += Number(turn.model !== null)
    reads += Number(turn.cachedInputTokens > 0)
    writes += Number(turn.cacheCreationTokens > 0)
    reasoning += Number(turn.reasoningOutputTokens > 0)
  }
  return [split, models, reads, writes, reasoning]
}

// Choose one projection for the whole session. Never append an unmatched sidecar row to the stream.
export function reconcileGrokTurns(
  updates: GrokTurn[],
  document: Fields | null,
  fallbackTime: number
): GrokTurn[] {
  if (!document) {
    return updates
  }
  const records = Array.isArray(document.turns)
    ? document.turns
    : Object.values(asRecord(document.turns) ?? {})
  const turns = new Map<string | number, GrokTurn>()
  const updatedAt = iso(document.updatedAt) ?? iso(document.timestamp) ?? iso(fallbackTime)
  for (const [index, raw] of records.entries()) {
    const record = asRecord(raw)
    if (!record) {
      continue
    }
    const timestamp =
      iso(record.endedAt) ??
      iso(record.timestamp) ??
      iso(record.completedAt) ??
      iso(record.timestampMs) ??
      iso(record.startedAt) ??
      (records.length === updates.length ? updates[index]?.timestamp : null) ??
      updatedAt
    if (timestamp) {
      const turn = turnFromUsage(asRecord(record.usage) ?? record, timestamp, modelId(record))
      if (turn) {
        turns.set(
          promptId(record) ??
            (typeof record.turnNumber === 'number' ? `turn:${record.turnNumber}` : index),
          turn
        )
      }
    }
  }

  const saved = [...turns.values()]
  const session = asRecord(document.session)
  const total = tokens(session?.totalTokens)
  const sum = (rows: GrokTurn[]) => rows.reduce((n, row) => n + row.totalTokens, 0)
  if (saved.length > updates.length) {
    return saved
  }
  if (saved.length && saved.length === updates.length) {
    const savedTotal = sum(saved)
    const streamedTotal = sum(updates)
    if (savedTotal === total && streamedTotal !== total) {
      return saved
    }
    if (savedTotal === streamedTotal) {
      const ledger = detailCoverage(saved)
      const stream = detailCoverage(updates)
      // Keep the stream on ties or if the ledger loses any other kind of detail.
      if (ledger.every((n, i) => n >= stream[i]) && ledger.some((n, i) => n > stream[i])) {
        return saved
      }
    }
  }
  if (updates.length || !session) {
    return updates
  }
  // Legacy logs may have just one session total, without an input/output split.
  const timestamp = iso(session.timestamp) ?? updatedAt
  const legacy = timestamp && turnFromUsage(session, timestamp, null)
  return legacy ? [legacy] : []
}
