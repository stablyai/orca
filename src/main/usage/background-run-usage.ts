import { appendFile, mkdir, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { asPlainRecord } from '#shared/validation/plain-record'

// An assistant's background runs save no transcript, so Orca keeps their token counts, never their
// words, in the agent's own transcript format: the usage scan then counts them like any chat's.

type Provider = 'claude' | 'codex'

/** Every Orca process and scan worker has the data folder in its environment. */
function backgroundRunUsageDir(provider: Provider): string | null {
  const userData = process.env.ORCA_USER_DATA_PATH
  return userData ? join(userData, 'background-run-usage', provider) : null
}

/** Leaves out what can't be opened, so these files never stop a refresh of ordinary transcripts. */
export async function listBackgroundRunUsageFiles(provider: Provider): Promise<string[]> {
  const dir = backgroundRunUsageDir(provider)
  const names = dir ? await readdir(dir).catch(() => []) : []
  const files: string[] = []
  for (const name of names.filter((entry) => entry.endsWith('.jsonl'))) {
    const path = join(dir!, name)
    // Opened, since on Windows an access check misses denied permissions.
    const handle = await open(path, 'r').catch(() => null)
    if (handle) {
      files.push(path)
      await handle.close()
    }
  }
  return files
}

const fieldsOf = (value: unknown): Record<string, unknown> => asPlainRecord(value) ?? {}

/** One queue: Codex's running totals only add up in the order they were reported. */
let writes: Promise<unknown> = Promise.resolve()

function record(provider: Provider, runId: unknown, rows: object[]): void {
  const dir = backgroundRunUsageDir(provider)
  if (!dir || typeof runId !== 'string' || !/^[\w-]+$/.test(runId)) {
    return
  }
  const lines = rows.map((row) => `${JSON.stringify(row)}\n`).join('')
  writes = writes
    .then(() => mkdir(dir, { recursive: true }))
    .then(() => appendFile(join(dir, `${runId}.jsonl`), lines, { mode: 0o600 }))
    .catch((error: unknown) => console.warn('[usage] Could not record a background run:', error))
}

const SCANNED_COUNT =
  /^(input|output|total|cached_input|cache_(read|write|creation)_input|ephemeral_1h_input|reasoning_output)_tokens$/

/** Only counts the scan reads. Unreported stays undefined: a zero would read as a count. */
function tokenCounts(reported: unknown): object | undefined {
  const entries = Object.entries(asPlainRecord(reported) ?? {}).map(([key, count]) => [
    key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
    count
  ])
  const counts = entries.filter(
    ([key, count]) => SCANNED_COUNT.test(String(key)) && Number(count) > 0
  )
  return asPlainRecord(reported) ? Object.fromEntries(counts) : undefined
}

/** Takes a run's frames, then null once it ends. Writes one row per reply, cancelled ones too. */
export function claudeBackgroundUsageRecorder(cwd: string) {
  let reply: { sessionId: unknown; requestId?: unknown; id: unknown; model: unknown } | null = null
  let usage = {}
  const finishReply = (): void => {
    if (reply && Object.keys(usage).length > 0) {
      const { id, model, ...ids } = reply
      const timestamp = new Date().toISOString()
      record('claude', ids.sessionId, [
        { type: 'assistant', ...ids, timestamp, cwd, message: { id, model, usage } }
      ])
    }
    reply = null
    usage = {}
  }
  return (frame: Record<string, unknown> | null): void => {
    const event = fieldsOf(frame?.event)
    const starts = event.type === 'message_start'
    const message = starts || frame?.type === 'assistant' ? (starts ? event : frame)?.message : null
    const { id, model } = fieldsOf(message)
    const reported = fieldsOf(message ?? (event.type === 'message_delta' ? event : null)).usage
    const { cache_creation, speed } = fieldsOf(reported)
    if (!frame || frame.type === 'result' || starts || (message && id !== reply?.id)) {
      finishReply()
    }
    if (frame && message) {
      reply = { sessionId: frame.session_id, requestId: frame.request_id, id, model }
    }
    const oneHour = cache_creation && { cache_creation: tokenCounts(cache_creation) }
    Object.assign(usage, tokenCounts(reported), oneHour, speed && { speed })
    if (event.type === 'message_stop') {
      finishReply()
    }
  }
}

/** `params`: a `thread/tokenUsage/updated` notification. */
export function recordCodexBackgroundUsage(
  params: unknown,
  rootThreadId: string,
  run: { cwd?: string; model?: string; serviceTier?: string }
): void {
  const { threadId = rootThreadId, turnId, tokenUsage } = fieldsOf(params)
  const { total, last } = fieldsOf(tokenUsage)
  const info = { total_token_usage: tokenCounts(total), last_token_usage: tokenCounts(last) }
  const settings = { service_tier: run.serviceTier }
  const timestamp = new Date().toISOString()
  record('codex', threadId, [
    // Named as its own root, so it never reads as a helper of an automation in the same folder.
    { type: 'session_meta', payload: { id: threadId, session_id: rootThreadId, cwd: run.cwd } },
    { type: 'turn_context', payload: { turn_id: turnId, model: run.model } },
    { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: settings } },
    { type: 'event_msg', timestamp, payload: { type: 'token_count', info } }
  ])
}
