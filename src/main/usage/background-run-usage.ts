import { appendFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asPlainRecord } from '#shared/validation/plain-record'

// An assistant's background runs save no transcript, so Orca keeps their token counts, never their
// words, in the agent's own transcript format: the usage scan then counts them like any chat's.

/** Every Orca process and scan worker has the data folder in its environment; tests may not. */
export function backgroundRunUsageDir(provider: 'claude' | 'codex'): string {
  return join(process.env.ORCA_USER_DATA_PATH || tmpdir(), 'background-run-usage', provider)
}

const fieldsOf = (value: unknown): Record<string, unknown> => asPlainRecord(value) ?? {}

/** One queue: Codex's running totals only add up in the order they were reported. */
let writes: Promise<unknown> = Promise.resolve()

function record(provider: 'claude' | 'codex', runId: unknown, rows: object[]): void {
  if (typeof runId !== 'string' || !/^[\w-]+$/.test(runId)) {
    return
  }
  const dir = backgroundRunUsageDir(provider)
  const lines = rows.map((row) => `${JSON.stringify(row)}\n`).join('')
  writes = writes
    .then(() => mkdir(dir, { recursive: true }))
    .then(() => appendFile(join(dir, `${runId}.jsonl`), lines, { mode: 0o600 }))
    .catch((error: unknown) => console.warn('[usage] Could not record a background run:', error))
}

export function claudeBackgroundUsageRecorder(cwd: string) {
  let reply: { id: unknown; model: unknown } | null = null
  return (frame: Record<string, unknown>): void => {
    const event = fieldsOf(frame.event)
    const message = fieldsOf(frame.message)
    if (frame.type === 'assistant') {
      reply = { id: message.id, model: message.model }
    }
    // A reply's final output count follows it; the scan keeps the highest count per reply.
    const usage = event.type === 'message_delta' ? event.usage : message.usage
    if (reply && usage) {
      const { session_id: sessionId } = frame
      const row = { type: 'assistant', sessionId, timestamp: new Date().toISOString(), cwd }
      record('claude', sessionId, [{ ...row, message: { ...reply, usage } }])
    }
  }
}

const snakeCaseKeys = (value: unknown): object =>
  Object.fromEntries(
    Object.entries(fieldsOf(value)).map(([key, count]) => [
      key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      count
    ])
  )

/** `params`: a `thread/tokenUsage/updated` notification. */
export function recordCodexBackgroundUsage(
  params: unknown,
  run: { cwd?: string; model?: string; serviceTier?: string }
): void {
  const { threadId, turnId, tokenUsage } = fieldsOf(params)
  const { total, last } = fieldsOf(tokenUsage)
  const info = { total_token_usage: snakeCaseKeys(total), last_token_usage: snakeCaseKeys(last) }
  const settings = { service_tier: run.serviceTier }
  const eventRow = (payload: object) => ({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload
  })
  record('codex', threadId, [
    { type: 'session_meta', payload: { id: threadId, cwd: run.cwd } },
    { type: 'turn_context', payload: { turn_id: turnId, model: run.model } },
    eventRow({ type: 'thread_settings_applied', thread_settings: settings }),
    eventRow({ type: 'token_count', info })
  ])
}
