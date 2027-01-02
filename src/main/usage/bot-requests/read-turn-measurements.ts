import { basename } from 'node:path'
import {
  addClaudeUsageTurn,
  parseClaudeUsageSourceRecord,
  type ClaudeUsageParsedSourceTurn
} from '../../claude-usage/transcript-record-parser'
import { createReadStream } from 'node:fs'
import { parseCodexUsageRecord } from '../../codex-usage/codex-usage-record-parser'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream,
  MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { releaseJsonlReadStream } from '../source-input/jsonl/jsonl-file-snapshot'
import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsagePersistedFile,
  ClaudeUsageTokenTotals
} from '../../claude-usage/types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudeSourceBlockId } from '#shared/agent-session/journal/claude-source-block-id'
import { totalClaudeTokens } from '../../claude-usage/claude-billable-tokens'
import {
  estimateCostUsd as priceClaude,
  longContextTurnTokens
} from '../../claude-usage/claude-model-pricing'
import { readClaudeUsageSourceCache } from '../../claude-usage/persisted-source-cache'
import {
  codexRolloutReplayStart,
  getProcessedFileInfo,
  createCodexUsageParseContext
} from '../../codex-usage/codex-rollout-file-parse'
import { estimateCostUsd as priceCodex } from '../../codex-usage/codex-usage-cost-estimate'
import type {
  CodexUsageDailyAggregate,
  CodexUsagePersistedFile,
  CodexUsageProcessedFile
} from '../../codex-usage/types'
import { loadUsageSourceCache, type UsageSourceCacheRef } from '../cache/usage-source-cache-file'
import { getLocalUsageDay } from '../reporting/range-query/usage-calendar-range'
import {
  MAX_USAGE_ROWS,
  type MeasuredUsage,
  type TurnMeasurement,
  type TurnMeasurementQuery
} from './turn-measurements'

// Bound optional replay so opening the breakdown cannot monopolize the scan worker.
const ROLLOUT_BUDGET = 256 * 1024 * 1024
const FILE_BUDGET = 256
const EVENT_BUDGET = 100_000

type Query = TurnMeasurementQuery & { sourceCache: UsageSourceCacheRef }

/** A failed or interrupted scan can leave the worker's sidecar a generation behind Stats. */
function matchesReport(
  query: Query,
  sourceGeneration: string | undefined,
  files: readonly { dailyAggregates: (ClaudeUsageDailyAggregate | CodexUsageDailyAggregate)[] }[]
) {
  // A fork can reclaim the exact same counts from a deleted owner on the same day.
  if (!sourceGeneration || sourceGeneration !== query.sourceGeneration) {
    return false
  }
  const remaining = new Map(query.daily)
  for (const file of files) {
    for (const row of file.dailyAggregates) {
      if (row.day >= query.from && row.day <= query.through) {
        const tokens = 'totalTokens' in row ? row.totalTokens : totalClaudeTokens(row)
        remaining.set(row.day, (remaining.get(row.day) ?? 0) - tokens)
      }
    }
  }
  return [...remaining.values()].every((total) => total === 0)
}

export async function readTurnMeasurements(
  query: Query,
  progress: (count: number) => void
): Promise<MeasuredUsage> {
  const sessions = new Set(query.sessionIds)
  const inRange = (day: string) => day >= query.from && day <= query.through
  const incomplete = new Set<string>()
  const result: MeasuredUsage = { rows: [], truncated: false }
  const budget = { bytes: ROLLOUT_BUDGET, deadline: performance.now() + 10_000, files: FILE_BUDGET }
  if (!sessions.size) {
    return result
  }
  if (query.providerId === 'claude') {
    const { sources, sourceGeneration } = await readClaudeUsageSourceCache(query.sourceCache)
    if (!matchesReport(query, sourceGeneration, sources)) {
      return { rows: [], truncated: true }
    }
    // A provider can reuse a message id for a second request, even on a different day.
    const claimed = new Set<string>()
    const reused = new Set<string>()
    let remaining = EVENT_BUDGET
    for (const file of sources) {
      if (!file.sessions.some((s) => sessions.has(s.sessionId))) {
        continue
      }
      remaining -= file.ownedDedupeKeys.length
      if (remaining < 0) {
        return { rows: [], truncated: true }
      }
      for (const key of file.ownedDedupeKeys) {
        const id = claudeIdentity(key)
        if (id && claimed.has(id)) {
          reused.add(id)
        } else if (id) {
          claimed.add(id)
        }
      }
    }
    for (const file of sources.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      const state = file.parseResumeState
      if (
        !file.sessions.some((s) => sessions.has(s.sessionId)) ||
        !file.dailyAggregates.some((d) => inRange(d.day))
      ) {
        continue
      }
      const values = file.deferredReconcilePending
        ? null
        : state
          ? checkpointReceipts(file, state)
          : await claudeReceipts(file, budget).catch(() => null)
      if (!values) {
        result.truncated = true
        continue
      }
      const selected = selectedClaudeReceipts(file, values, sessions, inRange, incomplete)
      for (const { sessionId, day, model, dedupeKey, tokens } of selected) {
        const uuid = claudeIdentity(dedupeKey)
        if (!uuid || reused.has(uuid)) {
          incomplete.add(sessionId)
          continue
        }
        const key = agentJournalItemKey({ provider: 'claude', sessionId, uuid })
        if (result.rows.length >= MAX_USAGE_ROWS) {
          return { rows: result.rows, truncated: true, incompleteSessions: [...incomplete] }
        }
        const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = tokens
        result.rows.push({
          sessionId,
          key,
          day,
          model,
          input: inputTokens,
          cacheRead: cacheReadTokens,
          cacheWrite: cacheWriteTokens,
          output: outputTokens,
          reasoning: 0,
          total: totalClaudeTokens(tokens),
          estimatedUsd: priceClaude(model, {
            ...tokens,
            longContext: longContextTurnTokens(model, tokens)
          })
        })
      }
      progress(1)
    }
    return { ...result, incompleteSessions: [...incomplete] }
  }

  const { sources, sourceGeneration } = await loadUsageSourceCache<CodexUsagePersistedFile>(
    query.sourceCache,
    'batched'
  )
  if (!matchesReport(query, sourceGeneration, sources)) {
    return { rows: [], truncated: true }
  }
  const candidates = sources
    .filter(
      (file) =>
        file.sessions.some((s) => sessions.has(s.sessionId)) &&
        file.dailyAggregates.some((d) => inRange(d.day))
    )
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  let events = EVENT_BUDGET
  const seen = new Set<string>()
  for (const [index, file] of candidates.entries()) {
    if (index >= FILE_BUDGET || result.rows.length >= MAX_USAGE_ROWS) {
      result.truncated = true
      break
    }
    const start = codexRolloutReplayStart(file)
    if (
      start === null ||
      file.size - start > budget.bytes ||
      file.ownedEventKeys.length > events ||
      performance.now() > budget.deadline
    ) {
      result.truncated = true
      continue
    }
    events -= file.ownedEventKeys.length
    const rows = await readRollout(file, start, sessions, inRange, seen, budget, incomplete).catch(
      () => null
    )
    progress(1)
    if (!rows || result.rows.length + rows.length > MAX_USAGE_ROWS) {
      result.truncated = true
      continue
    }
    result.rows.push(...rows)
  }
  return { ...result, incompleteSessions: [...incomplete] }
}

function claudeIdentity(dedupeKey: string): string | null {
  const parts = dedupeKey.split(':')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null
  }
  const uuid =
    parts[0] === 'uuid'
      ? parts[1]
      : claudeSourceBlockId(parts[0] === 'msg' ? parts[1] : parts[0], 0)
  return uuid
}

function sameFile(file: CodexUsageProcessedFile, read: CodexUsageProcessedFile) {
  return (
    file.size === read.size &&
    file.mtimeMs === read.mtimeMs &&
    file.physicalFileId === read.physicalFileId &&
    file.ctimeMs === read.ctimeMs
  )
}

type ReplayBudget = { bytes: number; deadline: number; files: number }

type ClaudeReceipt = {
  sessionId: string
  day: string
  model: string | null
  dedupeKey: string
  tokens: ClaudeUsageTokenTotals
}

/** Anonymous rows count in the scan's day and session totals but have no key to replay.
 * Compare both projections so old anonymous usage alone cannot spoil a recent result. */
function* selectedClaudeReceipts(
  file: ClaudeUsagePersistedFile,
  receipts: Iterable<ClaudeReceipt>,
  sessions: Set<string>,
  inRange: (day: string) => boolean,
  incomplete: Set<string>
) {
  const missing = new Map(file.sessions.map((s) => [s.sessionId, s.turnCount]))
  let remaining = file.dailyAggregates.reduce(
    (count, row) => count + (inRange(row.day) ? row.turnCount : 0),
    0
  )
  for (const receipt of receipts) {
    const { sessionId, day } = receipt
    missing.set(sessionId, (missing.get(sessionId) ?? 0) - 1)
    if (inRange(day)) {
      remaining--
      if (sessions.has(sessionId)) {
        yield receipt
      }
    }
  }
  if (remaining > 0) {
    for (const [id, count] of missing) {
      if (count > 0 && sessions.has(id)) {
        incomplete.add(id)
      }
    }
  }
}

function* checkpointReceipts(
  file: ClaudeUsagePersistedFile,
  state: NonNullable<ClaudeUsagePersistedFile['parseResumeState']>
): Generator<ClaudeReceipt> {
  for (const [index, counts] of state.ownedTokenMaxima.entries()) {
    const [
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheWrite1hTokens,
      projection
    ] = counts
    const part = projection === null ? null : state.projections[projection]
    const dedupeKey = file.ownedDedupeKeys[index]
    if (part && dedupeKey) {
      yield {
        ...part,
        dedupeKey,
        tokens: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cacheWrite1hTokens }
      }
    }
  }
}

/** Short transcripts and incomplete last lines have no resume checkpoint. Retain the scan's
 * ownership and cross-file streaming corrections even when replaying their local rows. */
async function claudeReceipts(file: ClaudeUsagePersistedFile, budget: ReplayBudget) {
  const remaining = new Set(file.ownedDedupeKeys)
  const turns: ClaudeUsageParsedSourceTurn[] = []
  const byKey = new Map<string, ClaudeUsageParsedSourceTurn>()
  const fallback = basename(file.path, '.jsonl')
  const complete = await readStableLines(file, 0, budget, (line) => {
    const row = parseClaudeUsageSourceRecord(line, fallback)
    if (row?.dedupeKey && remaining.has(row.dedupeKey)) {
      addClaudeUsageTurn(turns, byKey, row)
    }
    return byKey.size <= MAX_USAGE_ROWS
  })
  if (!complete || remaining.size !== byKey.size) {
    return null
  }
  for (const [
    key,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite1hTokens
  ] of file.appliedDeferredMaxima ?? []) {
    const turn = byKey.get(key)
    if (turn) {
      addClaudeUsageTurn(turns, byKey, {
        ...turn,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        cacheWrite1hTokens
      })
    }
  }
  const receipts: ClaudeReceipt[] = []
  for (const [dedupeKey, turn] of byKey) {
    const day = getLocalUsageDay(turn.timestamp)
    if (day) {
      receipts.push({ sessionId: turn.sessionId, model: turn.model, day, dedupeKey, tokens: turn })
    }
  }
  return receipts
}

/** One bounded pass. If a file changes during replay, its rows cannot represent the scan. */
async function readStableLines(
  file: CodexUsageProcessedFile,
  start: number,
  budget: ReplayBudget,
  visit: (line: string) => boolean
) {
  if (
    file.size <= start ||
    file.size - start > budget.bytes ||
    budget.files <= 0 ||
    performance.now() > budget.deadline
  ) {
    return false
  }
  budget.files--
  if (!sameFile(file, await getProcessedFileInfo(file.path))) {
    return false
  }
  const raw = createReadStream(file.path, { start, end: file.size - 1 })
  const limit = Math.min(budget.bytes, MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES)
  const stream = isZstdTranscriptPath(file.path) ? zstdTranscriptStream(raw, limit) : raw
  try {
    for await (const { line, byteLength } of splitTranscriptStreamLines(stream, 8 * 1024 * 1024)) {
      budget.bytes -= byteLength
      if (budget.bytes < 0 || performance.now() > budget.deadline || !visit(line)) {
        return false
      }
    }
  } catch {
    // Invalid streams may stop between record boundaries.
    budget.bytes -= limit
    return false
  } finally {
    stream.destroy()
    await releaseJsonlReadStream(raw)
  }
  return sameFile(file, await getProcessedFileInfo(file.path))
}

/** The scan owns fork deduplication. Replaying a selected file only supplies the missing turn link. */
async function readRollout(
  file: CodexUsagePersistedFile,
  start: number,
  sessions: Set<string>,
  inRange: (day: string) => boolean,
  seen: Set<string>,
  budget: ReplayBudget,
  incomplete: Set<string>
) {
  const remaining = new Set(file.ownedEventKeys)
  const rows = new Map<string, TurnMeasurement>()
  const context = createCodexUsageParseContext(file.path, { legacySourceSkipBytes: start })
  let receiptTurn: string | null = null
  function selectTurn(id: string | null) {
    receiptTurn = id
  }
  const complete = await readStableLines(file, start, budget, (line) => {
    const event = parseCodexUsageRecord(line, context, selectTurn)
    if (!event || !remaining.delete(event.eventKey) || seen.has(event.eventKey)) {
      return true
    }
    const day = getLocalUsageDay(event.timestamp)
    const key = receiptTurn
    if (!sessions.has(event.sessionId) || !day || !inRange(day)) {
      return true
    }
    if (
      !key ||
      event.inputTokens < event.cachedInputTokens + event.cacheWriteTokens ||
      event.outputTokens < event.reasoningOutputTokens
    ) {
      incomplete.add(event.sessionId)
      return true
    }
    const { sessionId, model } = event
    const group = JSON.stringify([sessionId, key, day, model])
    const row = rows.get(group) ?? {
      sessionId,
      key,
      day,
      model,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
      total: 0,
      estimatedUsd: 0
    }
    const price = priceCodex(model, event)
    row.input += event.inputTokens - event.cachedInputTokens - event.cacheWriteTokens
    row.cacheRead += event.cachedInputTokens
    row.cacheWrite += event.cacheWriteTokens
    row.output += event.outputTokens
    row.reasoning += event.reasoningOutputTokens
    row.total += event.totalTokens
    row.estimatedUsd = row.estimatedUsd === null || price === null ? null : row.estimatedUsd + price
    rows.set(group, row)
    return rows.size <= MAX_USAGE_ROWS
  })
  if (!complete || remaining.size) {
    return null
  }
  for (const key of file.ownedEventKeys) {
    seen.add(key)
  }
  return [...rows.values()]
}
