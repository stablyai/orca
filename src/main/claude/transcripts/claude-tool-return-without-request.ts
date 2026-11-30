/** Whether Claude's transcript shows a turn stuck after a tool returned: no model request was built
 *  for the tool's result. Claude writes an `api-request` row when it builds each request, retries
 *  included (Claude 2.1.325, 300 sessions), but only behind an internal flag, and a compaction's
 *  request writes none. So this says yes only when the transcript proves it, and null on any doubt. */
import { readClaudeTranscriptTailText } from './claude-transcript-tail-text'

// Many request rows, and the newest tool batch, fit well inside this.
const TAIL_BYTES = 512 * 1024

/** When the newest tool result was written, if no request followed it; else null. */
export function claudeToolReturnWithoutRequest(transcript: string): number | null {
  // A row still being appended (a request's, say) may be the one this would say never came.
  if (!transcript.endsWith('\n')) {
    return null
  }
  // A request row since the last prompt or result: the recorder is on for this run of Claude.
  let requestRecorded = false
  // The newest assistant message: whether its own request was recorded, whether its reply
  // finished, and its tool calls.
  let batch: {
    id: unknown
    requested: boolean
    finished: boolean
    uses: Set<string>
    results: Set<string>
  } | null = null
  let lastResultAt: number | null = null
  const lines = transcript.split('\n')
  for (const [index, line] of lines.entries()) {
    const row = parseRow(line)
    if (!row) {
      // Only the tail's first line may be cut by the read; any other unreadable row (a sibling
      // call's, say) leaves the batch unknown. Stopping there also bounds the work: each failed
      // parse throws, and a tail of them held main for 700 ms.
      if (index > 0 && line.trim() !== '') {
        return null
      }
      continue
    }
    if (row.type === 'api-request') {
      requestRecorded = true
      lastResultAt = null
      continue
    }
    // A subagent's rows are its own requests' business; metadata rows are not the conversation.
    if (
      row.isSidechain === true ||
      typeof row.type !== 'string' ||
      !CONVERSATION_ROWS.has(row.type)
    ) {
      continue
    }
    lastResultAt = null
    const message = isRecord(row.message) ? row.message : null
    const content = Array.isArray(message?.content) ? message.content : null
    if (row.type === 'assistant' && message) {
      if (!batch || batch.id !== message.id) {
        batch = {
          id: message.id,
          requested: requestRecorded,
          finished: false,
          uses: new Set(),
          results: new Set()
        }
      }
      // Every row of a reply carries its final stop reason (0 of 14,911 replies mixed); one cut off
      // mid-stream has none.
      batch.finished = message.stop_reason === 'tool_use'
      for (const block of content ?? []) {
        if (isRecord(block) && block.type === 'tool_use' && typeof block.id === 'string') {
          batch.uses.add(block.id)
        }
      }
      continue
    }
    requestRecorded = false
    const results = row.type === 'user' && content ? toolResultIds(content) : null
    const current = batch
    if (!results || !current) {
      continue
    }
    for (const id of results) {
      current.results.add(id)
    }
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    if (Number.isFinite(at) && results.every((id) => current.uses.has(id))) {
      lastResultAt = at
    }
  }
  // Unless the request that produced this reply was recorded, the recorder may be off (it is
  // checked per request): a missing row proves nothing.
  if (!batch?.requested || lastResultAt === null || !batch.finished || batch.uses.size === 0) {
    return null
  }
  // A sibling call still running feeds the same next request.
  return [...batch.uses].every((id) => batch.results.has(id)) ? lastResultAt : null
}

export type ClaudeToolReturnCheck = {
  transcriptPath: string
  quietMs: number
  /** False once the wait this check is for has ended: a queued check then reads nothing. */
  stillWanted: () => boolean
  now?: number
  /** Another agent's transcript format (Codex's rollout); Claude's by default. */
  parse?: (transcript: string) => number | null
  /** How much of the transcript's end to read; TAIL_BYTES by default. */
  tailBytes?: number
}

/** The tool's return time, only if it returned at least `quietMs` ago with no request since.
 *  Settles within CHECK_DEADLINE_MS of the call, queue wait included: it only labels a notice that
 *  must not wait on it. */
export function readClaudeToolReturnWithoutRequest(
  input: ClaudeToolReturnCheck
): Promise<number | null> {
  const now = input.now ?? Date.now()
  const giveUpAt = Date.now() + CHECK_DEADLINE_MS
  const check = withDeadline(checks.then(() => checkToolReturn(input, now, giveUpAt)))
  checks = check.catch(() => {})
  return check
}

// A read that never returns (a stale network mount) must not hold any notice past this.
const CHECK_DEADLINE_MS = 5_000

function withDeadline(check: Promise<number | null>): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), CHECK_DEADLINE_MS)
  })
  return Promise.race([check, deadline]).finally(() => clearTimeout(timer))
}

// One check at a time, each parse after a turn of the event loop: a burst of quiet workers costs
// main one parse at a time (about 1 ms per 512 KB), not all of them back to back (1,000 at once
// held the event loop 596 ms).
let checks: Promise<unknown> = Promise.resolve()
// A read still out when the next check runs (checks run one at a time) outlived its check's
// deadline: until it returns no check reads, so a hung mount holds at most one filesystem thread.
let readOut = false

async function checkToolReturn(
  input: ClaudeToolReturnCheck,
  now: number,
  giveUpAt: number
): Promise<number | null> {
  if (readOut || Date.now() >= giveUpAt || !input.stillWanted()) {
    return null
  }
  const text = await readTail(input.transcriptPath, input.tailBytes ?? TAIL_BYTES)
  if (text === null) {
    return null
  }
  await new Promise((resolve) => setImmediate(resolve))
  if (Date.now() >= giveUpAt || !input.stillWanted()) {
    return null
  }
  const at = (input.parse ?? claudeToolReturnWithoutRequest)(text)
  return at !== null && now - at >= input.quietMs ? at : null
}

function readTail(transcriptPath: string, bytes: number): Promise<string | null> {
  readOut = true
  return readClaudeTranscriptTailText(transcriptPath, bytes).finally(() => {
    readOut = false
  })
}

const CONVERSATION_ROWS = new Set(['user', 'assistant', 'system'])

/** A user row that is only tool results (a typed prompt or interrupt is something else). */
function toolResultIds(content: unknown[]): string[] | null {
  const ids: string[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') {
      return null
    }
    ids.push(block.tool_use_id)
  }
  return ids.length > 0 ? ids : null
}

function parseRow(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{')) {
    return null
  }
  try {
    const row: unknown = JSON.parse(line)
    return isRecord(row) ? row : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
