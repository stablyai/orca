import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isSafeAntigravityConversationId } from '../antigravity/transcripts/antigravity-brain-paths'
import {
  findAntigravityPromptBucketWorkspace,
  indexAntigravityHistory,
  type AntigravityHistoryIndex
} from '../ai-vault/scanners/antigravity/antigravity-history-prompt'
import { readAntigravityOpeningPrompt } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-parser'
import { ANTIGRAVITY_INDEX_MAX_BYTES } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../shared/file-content/node-bounded-file-reader'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { record } from '../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { extractString } from '../../shared/text/trimmed-string'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import type {
  AntigravityUsageAttributedEvent,
  AntigravityUsageDailyAggregate,
  AntigravityUsageMetric,
  AntigravityUsagePersistedFile,
  AntigravityUsageRoots,
  AntigravityUsageSession
} from './types'

type ParsedEvent = Omit<
  AntigravityUsageAttributedEvent,
  'day' | 'projectKey' | 'projectLabel' | 'repoId' | 'worktreeId'
> & { cwd: string | null }

type Transcript = { home: string; id: string; path: string; mtimeMs: number; size: number }

const aggregation = createUsageEventAggregation<
  AntigravityUsageAttributedEvent,
  AntigravityUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

const count = (value: unknown): number => Math.max(0, ensureNumber(value))

/** One PLANNER_RESPONSE line; `input_tokens` excludes `cache_read_tokens`, thinking is part of output. */
export function parseAntigravityUsageLine(
  line: string,
  sessionId: string,
  cwd: string | null
): (ParsedEvent & { stepIndex: number | null }) | null {
  if (!line.includes('PLANNER_RESPONSE')) {
    return null
  }
  let entry: ReturnType<typeof record>
  try {
    entry = record(JSON.parse(line))
  } catch {
    return null
  }
  const createdAt = extractString(entry?.created_at)
  if (!entry || entry.type !== 'PLANNER_RESPONSE' || !createdAt) {
    return null
  }
  const timestamp = new Date(createdAt)
  const cachedInputTokens = count(entry.cache_read_tokens)
  const inputTokens = count(entry.input_tokens) + cachedInputTokens
  const outputTokens = count(entry.output_tokens)
  const totalTokens = inputTokens + outputTokens
  if (Number.isNaN(timestamp.getTime())) {
    return null
  }
  return {
    sessionId,
    timestamp: timestamp.toISOString(),
    model: extractString(entry.model),
    cwd,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    // Some models omit thinking_output_tokens; it stays inside output either way.
    reasoningOutputTokens: Math.min(count(entry.thinking_output_tokens), outputTokens),
    totalTokens,
    stepIndex: typeof entry.step_index === 'number' ? entry.step_index : null
  }
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
}

/** Standalone agy home, Orca's managed homes, and every per-chat slot home. */
async function listAntigravityHomes(roots: AntigravityUsageRoots | undefined, userHome: string) {
  const homes = [join(userHome, '.gemini', 'antigravity-cli'), ...(roots?.homes ?? [])]
  for (const slotRoot of roots?.slotRoots ?? []) {
    homes.push(...(await listDirs(slotRoot)).map((slot) => join(slotRoot, slot)))
  }
  return homes
}

async function listTranscripts(homes: string[]): Promise<Transcript[]> {
  const byId = new Map<string, Transcript>()
  for (const home of homes) {
    for (const id of await listDirs(join(home, 'brain'))) {
      if (!isSafeAntigravityConversationId(id)) {
        continue
      }
      const path = join(home, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
      const info = await stat(path).catch(() => null)
      if (!info?.isFile()) {
        continue
      }
      const candidate = { home, id, path, mtimeMs: info.mtimeMs, size: info.size }
      // A conversation copied between homes counts once: keep its longest transcript.
      const existing = byId.get(id)
      if (!existing || candidate.size > existing.size) {
        byId.set(id, candidate)
      }
    }
  }
  return [...byId.values()].sort((left, right) => left.path.localeCompare(right.path))
}

/** Null when the read failed; an absent or oversized history is a settled empty index. */
async function readHistory(home: string): Promise<AntigravityHistoryIndex | null> {
  try {
    const read = await readNodeFileWithinLimit(
      join(home, 'history.jsonl'),
      ANTIGRAVITY_INDEX_MAX_BYTES,
      { regularFileOnly: true }
    )
    return indexAntigravityHistory(read.buffer.toString('utf8'))
  } catch (error) {
    return isDefinitiveAbsence(error) || error instanceof NodeFileReadTooLargeError
      ? indexAntigravityHistory(null)
      : null
  }
}

/** Undefined when the metadata exists but could not be read. */
async function readAcpCwd(home: string, id: string): Promise<string | null | undefined> {
  try {
    const meta = record(
      JSON.parse(await readFile(join(home, 'conversations', `${id}.meta`), 'utf8'))
    )
    return extractString(meta?.cwd)
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : undefined
  }
}

export async function scanAntigravityUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousFiles: AntigravityUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  roots?: AntigravityUsageRoots,
  userHome = homedir()
) {
  const transcripts = await listTranscripts(await listAntigravityHomes(roots, userHome))
  const previousByPath = new Map(previousFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const historyByHome = new Map<string, ReturnType<typeof readHistory>>()
  const processedFiles: AntigravityUsagePersistedFile[] = []
  for (const transcript of transcripts) {
    const previous = previousByPath.get(transcript.path)
    if (
      previous?.mtimeMs === transcript.mtimeMs &&
      previous.size === transcript.size &&
      !previous.attributionIncomplete &&
      Array.isArray(previous.sessions) &&
      Array.isArray(previous.dailyAggregates)
    ) {
      processedFiles.push(previous)
      continue
    }
    try {
      processedFiles.push(await parseTranscript(transcript))
    } catch {
      // A vanished or unreadable transcript is retried on the next scan.
    }
    onFilesScanned?.(1)
  }

  async function parseTranscript(transcript: Transcript): Promise<AntigravityUsagePersistedFile> {
    if (!historyByHome.has(transcript.home)) {
      historyByHome.set(transcript.home, readHistory(transcript.home))
    }
    const history = await historyByHome.get(transcript.home)!
    const resolvedCwd =
      history?.byId.get(transcript.id) ?? (await readAcpCwd(transcript.home, transcript.id))
    // Older history rows carry no conversation id; only the opening prompt links them.
    const cwd =
      resolvedCwd ??
      (history?.hasPromptOnlyEntries && !history.byId.has(transcript.id)
        ? findAntigravityPromptBucketWorkspace(
            await readAntigravityOpeningPrompt(transcript.path),
            history.byPrompt
          )
        : null)
    // A step rewritten after streaming keeps only its final counters.
    const byStep = new Map<string | number, AntigravityUsageAttributedEvent>()
    let ordinal = 0
    await visitJsonlLinesFromOffset(transcript.path, 0, (line) => {
      const parsed = parseAntigravityUsageLine(line, transcript.id, cwd)
      const attributed = parsed && attributeUsageEvent(parsed, resolveWorktree)
      if (attributed) {
        byStep.set(attributed.stepIndex ?? `line:${ordinal++}`, attributed)
      }
    })
    return {
      path: transcript.path,
      mtimeMs: transcript.mtimeMs,
      size: transcript.size,
      ...(history === null || resolvedCwd === undefined ? { attributionIncomplete: true } : {}),
      ...aggregation.aggregate([...byStep.values()].filter((event) => event.totalTokens > 0))
    }
  }

  const sessionsById = new Map<string, AntigravityUsageSession>()
  const dailyByKey = new Map<string, AntigravityUsageDailyAggregate>()
  for (const file of processedFiles) {
    aggregation.mergeSessions(sessionsById, file.sessions)
    aggregation.mergeDailyAggregates(dailyByKey, file.dailyAggregates)
  }
  return {
    processedFiles,
    sessions: aggregation.finalizeSessions(sessionsById),
    dailyAggregates: aggregation.sortDailyAggregates(dailyByKey)
  }
}
