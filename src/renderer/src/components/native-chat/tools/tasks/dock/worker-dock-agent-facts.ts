import { formatContextTokenCount } from '../../../../../../../shared/native-chat/native-chat-context-usage-summary'
import { subagentEntryRunsOn } from '../../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { sayNativeChatSessionOptionTranslated as sayOption } from '../../../session/options/controls/native-chat-session-option-labels-text'
import { sayNativeChatSubagentGroupTranslated as say } from '../../../subagents/native-chat-subagent-group-words-text'

/** What any provider's agent runs on and has used, as its own chat's header says it. */
export function workerDockAgentFacts(agent: {
  model?: string
  effort?: string
  tokens?: number
}): string {
  return [
    subagentEntryRunsOn(agent, sayOption),
    agent.tokens ? say('tokens', { value0: formatContextTokenCount(agent.tokens) }) : null
  ]
    .filter(Boolean)
    .join(' · ')
}
