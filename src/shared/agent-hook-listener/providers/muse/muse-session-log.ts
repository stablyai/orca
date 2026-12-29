import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { readJsonlCursor } from '../codex/codex-rollout-jsonl-cursor'
import { type JsonlCursor, type JsonRecord, record } from '../codex/codex-rollout-jsonl-format'
import { noteMuseEffortRecord, type MuseLiveEffort } from './muse-live-effort'

// Muse stores local-date shards under <XDG_DATA_HOME>/muse/sessions (default ~/.local/share/muse/sessions): YYYY/MM/DD/<uuid>/session.jsonl. No upstream override exists.
export function resolveMuseSessionsDir(override?: string): string {
  const trimmedOverride = override?.trim()
  if (trimmedOverride && isAbsolute(trimmedOverride)) {
    return trimmedOverride
  }
  // A relative XDG_DATA_HOME is invalid per the XDG spec; ignore it like a missing one.
  const xdg = process.env.XDG_DATA_HOME?.trim()
  const dataHome = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share')
  return join(dataHome, 'muse', 'sessions')
}

const UUID_V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY_MS = 24 * 60 * 60 * 1000
const YEAR_SEGMENT = /^\d{4}$/
const TWO_DIGIT_SEGMENT = /^\d{2}$/
const SESSION_ID_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Matches only the leaf `YYYY/MM/DD/<sessionId>/session.jsonl` layout so shard directories or subagents are never treated as session roots. */
export function isMuseSessionRelativePath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean)
  if (parts.length !== 5) {
    return false
  }
  const [year, month, day, sessionId, fileName] = parts
  return (
    fileName === 'session.jsonl' &&
    YEAR_SEGMENT.test(year ?? '') &&
    TWO_DIGIT_SEGMENT.test(month ?? '') &&
    TWO_DIGIT_SEGMENT.test(day ?? '') &&
    SESSION_ID_SEGMENT.test(sessionId ?? '')
  )
}

function dayParts(date: Date, utc: boolean): string[] {
  const year = utc ? date.getUTCFullYear() : date.getFullYear()
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1
  const day = utc ? date.getUTCDate() : date.getDate()
  return [String(year), String(month).padStart(2, '0'), String(day).padStart(2, '0')]
}

/** When Muse created a session or main-agent run, read from its UUIDv7 id. */
export function museIdCreatedAt(id: string | undefined): number | undefined {
  const match = UUID_V7.exec(id ?? '')
  return match ? Number.parseInt(`${match[1]}${match[2]}`, 16) : undefined
}

/** Locates a live session's log from its UUIDv7 id, whose timestamp names the date shard. */
export function findMuseSessionLogPath(
  sessionId: string,
  sessionsDir = resolveMuseSessionsDir()
): string | undefined {
  const startedAt = museIdCreatedAt(sessionId)
  if (startedAt === undefined) {
    return undefined
  }
  const candidates = new Set<string>()
  // Why: the shard uses Muse's local zone, which can differ from ours (relay, TZ env), so probe neighbors.
  for (const offset of [0, -DAY_MS, DAY_MS]) {
    const date = new Date(startedAt + offset)
    for (const utc of [false, true]) {
      candidates.add(join(sessionsDir, ...dayParts(date, utc), sessionId, 'session.jsonl'))
    }
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

export type MuseUserInputQuestion = Record<string, unknown>

export type MusePendingUserInput = {
  promptId: string
  /** Muse run that asked; equals the hook payload's `turn_id`. */
  runId?: string
  questions: MuseUserInputQuestion[]
}

export type MuseSessionLogState = {
  sessionId: string
  cursor: JsonlCursor
  pending: Map<string, MusePendingUserInput>
  effort: MuseLiveEffort
  completedRunIds: Set<string>
}

// Frame children hold their records as escaped JSON.
const READ_EVENT_KIND =
  /"(?:user_input_prompt_|terminal\\?"|\/effort\\?"|reasoning_effort_reconfigure\\?")/

export function createMuseSessionLogState(sessionId: string): MuseSessionLogState {
  return {
    sessionId,
    cursor: { offset: 0, carry: '' },
    pending: new Map(),
    completedRunIds: new Set(),
    effort: {}
  }
}

/** Muse batches some records into a `retained_frame` whose `children[].record_json` hold them as strings. */
export function unwrapMuseLogRecords(line: JsonRecord): JsonRecord[] {
  if (!Array.isArray(line.children)) {
    return [line]
  }
  const records: JsonRecord[] = []
  for (const child of line.children) {
    const raw: unknown = record(child)?.record_json
    let value: unknown = raw
    try {
      value = typeof raw === 'string' ? JSON.parse(raw) : raw
    } catch {
      value = undefined
    }
    const parsed = record(value)
    if (parsed) {
      records.push(parsed)
    }
  }
  return records
}

function applyRunCompletedRecord(log: MuseSessionLogState, entry: JsonRecord): void {
  const payload = record(entry.payload)
  const event = payload?.kind === 'run' ? record(payload.event) : undefined
  if (
    event?.kind === 'terminal' &&
    event.terminal === 'completed' &&
    typeof payload?.run_id === 'string'
  ) {
    log.completedRunIds.add(payload.run_id)
  }
}

/** Whether the log, as last read, ends the run a hook's `turn_id` names. */
export function museRunCompleted(log: MuseSessionLogState, turnId: string | undefined): boolean {
  return turnId !== undefined && log.completedRunIds.has(turnId)
}

function applyUserInputRecord(log: MuseSessionLogState, entry: JsonRecord): void {
  const payload = record(entry.payload)
  const event = record(payload?.event)
  const promptId = typeof event?.prompt_id === 'string' ? event.prompt_id : undefined
  if (!event || !promptId) {
    return
  }
  if (event.kind === 'user_input_prompt_requested') {
    const questions = Array.isArray(event.questions)
      ? event.questions.flatMap((question: unknown) => {
          const item = record(question)
          return item ? [item] : []
        })
      : []
    const runId = typeof payload?.run_id === 'string' ? payload.run_id : undefined
    log.pending.delete(promptId)
    log.pending.set(promptId, { promptId, runId, questions })
  } else if (event.kind === 'user_input_prompt_settled') {
    log.pending.delete(promptId)
  }
}

/** Advances the log and returns the newest unanswered `request_user_input` prompt of `turnId`'s run. */
export function readMusePendingUserInput(
  log: MuseSessionLogState,
  turnId: string | undefined,
  sessionsDir?: string
): MusePendingUserInput | undefined {
  log.cursor.filePath ??= findMuseSessionLogPath(log.sessionId, sessionsDir)
  // Why: most log lines are large model/tool records; parse only the event kinds we read.
  const lines = readJsonlCursor(log.cursor, (line) => READ_EVENT_KIND.test(line))
  for (const line of lines ?? []) {
    for (const entry of unwrapMuseLogRecords(line)) {
      applyUserInputRecord(log, entry)
      noteMuseEffortRecord(log.effort, entry)
      applyRunCompletedRecord(log, entry)
    }
  }
  // Why: a question left open by a crash or interrupt stays in the log; only the live turn's can block.
  const pending = Array.from(log.pending.values())
  return pending.findLast((prompt) => !turnId || !prompt.runId || prompt.runId === turnId)
}
