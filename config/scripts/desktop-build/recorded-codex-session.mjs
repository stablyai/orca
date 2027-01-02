import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One synthetic Codex session, so the order recorder also runs the Codex readers. */
export function writeRecordedCodexSession(sessionsDir) {
  const directory = join(sessionsDir, '2026', '01', '01')
  mkdirSync(directory, { recursive: true })
  const id = '00000000-0000-7000-8000-000000000000'
  const timestamp = '2026-01-01T12:00:00.000Z'
  const cwd = '/repo/app'
  const usage = (turns) => ({
    input_tokens: 17 * turns,
    cached_input_tokens: 5 * turns,
    output_tokens: 3 * turns,
    total_tokens: 20 * turns
  })
  const turn = (number) => [
    { type: 'event_msg', payload: { type: 'user_message', message: `reattach ${number}` } },
    {
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: `call-${number}`, output: 'stale cursor' }
    },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: `published ${number}` }]
      }
    },
    {
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { total_token_usage: usage(number), last_token_usage: usage(1) }
      }
    }
  ]
  const rows = [
    { type: 'session_meta', payload: { id, timestamp, cwd, cli_version: '0.98.0' } },
    { type: 'turn_context', payload: { cwd, model: 'gpt-5.2-codex' } },
    ...[1, 2, 3].flatMap(turn)
  ]
  writeFileSync(
    join(directory, `rollout-2026-01-01T12-00-00-${id}.jsonl`),
    `${rows.map((row) => JSON.stringify({ timestamp, ...row })).join('\n')}\n`
  )
}
