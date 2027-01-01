import {
  insertBeforeAgentArgTerminator,
  removeAgentArgOption
} from '../../agent-session/options/launch/agent-session-option-agent-args'
import { recordedAgentCommandHead } from './recorded-agent-command-head'
import {
  tokenizeStartupCommand,
  typedStartupArgQuoter,
  type AgentStartupShell
} from './tui-agent-startup-shell'

type RecordedLaunch = { agentArgs?: string | null; agentCommand?: string | null }

/** The recorded launch on the model a person later chose, so this resume and the next one replay it. */
export function withLiveClaudeModel<Recorded extends RecordedLaunch>(
  recorded: Recorded,
  model: string | undefined,
  shell: AgentStartupShell
): Recorded {
  const typed = recorded.agentArgs?.trim() ?? ''
  const args = tokenizeStartupCommand(typed, shell)
  if (!model || !args.ok) {
    return recorded
  }
  const command = recorded.agentCommand?.trim()
  const head = command && typed ? recordedAgentCommandHead(command, typed, shell) : command
  if (head === null) {
    return recorded
  }
  const agentArgs = insertBeforeAgentArgTerminator(
    'claude',
    removeAgentArgOption('claude', args.tokens, ['--model']),
    ['--model', model]
  )
    .map(typedStartupArgQuoter(typed, shell))
    .join(' ')
  return { ...recorded, agentArgs, ...(head ? { agentCommand: `${head} ${agentArgs}` } : {}) }
}
