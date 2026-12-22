import type { RunOutcome } from '../../contracts'
import type { AgentRow } from './orca-cli'

export type Said = Pick<AgentRow, 'lastAssistantMessage' | 'toolName' | 'toolInput'>

const ASKS = /^(mcp__.*__)?(ask_?user(_?question)?|ask_?question|request_?user_?input)$/i
// Orca keeps a failed command's output in the same field as what the agent said.
const FAILED_COMMAND = /^\s*(Error: )?Exit code \d+/

/** The agent's own last words, or undefined when Orca only has a failed command's output. */
function agentSaid(agent: Said | undefined): string | undefined {
  const said = agent?.lastAssistantMessage
  return said && !FAILED_COMMAND.test(said) ? said : undefined
}

/** Set only for a tool permission prompt, which can clear without a person; a question cannot. */
export function permissionPrompt({ toolName, toolInput }: Said): string | undefined {
  return toolName && !ASKS.test(toolName)
    ? `Allow ${toolName}${toolInput ? `: ${toolInput}` : ''}?`
    : undefined
}

/** What a waiting agent wants: the pending tool call says it, the last message often does not. */
function agentQuestion(agent: Said): string | undefined {
  const { toolName, toolInput } = agent
  if (toolName && ASKS.test(toolName)) {
    return toolInput || agentSaid(agent)
  }
  return permissionPrompt(agent) ?? agentSaid(agent)
}

export const waitingRun = (agent: Said): Extract<RunOutcome, { kind: 'blocked' }> => ({
  kind: 'blocked',
  cost: 0,
  reason: 'needs input',
  question: agentQuestion(agent),
  message: agentSaid(agent)
})

export const interruptedRun = (agent: Said): RunOutcome => ({
  kind: 'blocked',
  cost: 0,
  reason: 'the agent was interrupted',
  message: agentSaid(agent)
})

export const crashedRun = (agent: Said | undefined): RunOutcome => ({
  kind: 'crash',
  cost: 0,
  reason: 'the agent terminal exited before finishing',
  message: agentSaid(agent)
})
