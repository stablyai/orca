import type { AgentSessionFailureFact } from './agent-session-failure'
import {
  agentSessionFailureSentence,
  type AgentSessionFailureSurface
} from './agent-session-failure-words'

const NAME_SLOT = '{{agent}}'

/** Sentences older hosts write and saved chats keep. */
const EARLIER_HOST_WORDS: Partial<Record<AgentSessionFailureFact['kind'], string>> = {
  conversationOpenElsewhere:
    'Another Codex window, terminal or chat has this conversation open. Close it there and try again.'
}

/** How the host worded a failure; `writtenName` is set only when the text names another agent than `agentName`. */
export function readHostFailureWords(
  text: string,
  failure: AgentSessionFailureFact,
  agentName: string | undefined
): { surface: AgentSessionFailureSurface; writtenName?: string } | undefined {
  if (text === EARLIER_HOST_WORDS[failure.kind]) {
    return { surface: 'row' }
  }
  for (const surface of ['row', 'rejection'] as const) {
    const saysName = (name: string | undefined): boolean =>
      text === agentSessionFailureSentence(failure, surface, { agentName: name })
    // Some hosts record these words without the agent's name.
    if (saysName(agentName) || saysName(undefined)) {
      return { surface }
    }
    const [prefix, ...rest] = agentSessionFailureSentence(failure, surface, {
      agentName: NAME_SLOT
    }).split(NAME_SLOT)
    const nameLength = (text.length - prefix.length - rest.join('').length) / rest.length
    const writtenName = text.slice(prefix.length, prefix.length + nameLength)
    if (writtenName && saysName(writtenName)) {
      return { surface, writtenName }
    }
  }
  return undefined
}
