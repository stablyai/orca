import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'

const FORK_SOURCE_FAILURE_IDS = [
  'forkOriginalMissing',
  'forkOriginalUnavailable',
  'forkOriginalMissingNamed',
  'forkOriginalUnavailableNamed',
  'forkOriginalLatestOnly',
  'forkOriginalLatestOnlyNamed'
] as const

/** Translate authored original-chat refusals without changing other fork failures. */
export function agentSessionForkSourceFailureWords(
  message: string,
  agent: string,
  say: AgentSessionFailureSay
): string | null {
  for (const id of FORK_SOURCE_FAILURE_IDS) {
    const [prefix, suffix] = sayAgentSessionFailureEnglish(id, { agent }).split('{{detail}}')
    if (
      suffix === undefined
        ? message === prefix
        : message.startsWith(prefix) && message.endsWith(suffix)
    ) {
      return say(id, {
        agent,
        ...(suffix === undefined ? {} : { detail: message.slice(prefix.length, -suffix.length) })
      })
    }
  }
  return null
}
