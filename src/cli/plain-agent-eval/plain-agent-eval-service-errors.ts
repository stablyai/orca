// Tells a run the model service refused from a run the agent got wrong.
import type { EvalAgent } from '../bot-automation-eval/bot-automation-eval-host'
import { jsonEvents } from './plain-agent-eval-agents'

const LIMIT =
  /\b(429|rate.?limit|usage limit|limit reached|quota|accounts? unavailable|no available accounts?)\b/i
const OUTAGE =
  /\b(500|502|503|504|529|overloaded|unavailable|internal server error|stream disconnected|connection (error|reset|refused)|timed out waiting)\b/i

export type ServiceError = 'limit' | 'outage'

/** Null when the agent finished its turn, whatever it answered. */
export function serviceError(
  agent: EvalAgent,
  stdout: string,
  stderr: string
): ServiceError | null {
  const all = jsonEvents(stdout)
  const said: string[] = []
  if (agent === 'claude') {
    const result = all.findLast((event) => event.type === 'result')
    if (result && !result.is_error) {
      return null
    }
    said.push(String(result?.result ?? ''))
  } else if (agent === 'codex') {
    if (all.some((event) => event.type === 'turn.completed')) {
      return null
    }
    for (const event of all) {
      if (event.type === 'error' || event.type === 'turn.failed') {
        said.push(String(event.message ?? event.error?.message ?? ''))
      }
    }
  } else {
    const result = all.findLast((event) => event.event === 'result')?.result
    if (result?.response) {
      return null
    }
    said.push(String(result?.error?.message ?? result?.error ?? ''))
  }
  const text = [...said, stderr.slice(-2000)].join('\n')
  return LIMIT.test(text) ? 'limit' : OUTAGE.test(text) ? 'outage' : null
}
