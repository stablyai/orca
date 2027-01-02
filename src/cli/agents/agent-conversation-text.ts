import type { AgentConversationRow } from '#shared/agent-conversations/agent-conversation-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { agentOutcomeSuffix, oneLine } from '../workspaces/worktree-ps-format'

function literalModel(model: string): string {
  return model.replace(/[\p{Cc}\p{Cf}]/gu, (character) => {
    const codePoint = character.codePointAt(0)!
    return `\\u{${codePoint.toString(16)}}`
  })
}

function address(row: AgentConversationRow): string {
  return row.orcaSessionId
    ? `${ORCA_SESSION_ADDRESS_PREFIX}${row.orcaSessionId}`
    : 'none yet (Orca names a terminal agent after its first report)'
}

export function formatAgentConversationRow(row: AgentConversationRow): string {
  const { state, mainAgentState = state, mainAgentOutcome } = row
  const suffix = agentOutcomeSuffix({
    state,
    mainAgent: { state: mainAgentState, outcome: mainAgentOutcome }
  })
  return [
    `${row.repo ? `${row.repo} › ` : ''}${row.workspace} · ${row.agent ?? 'agent'} ${row.kind} · ${state}${suffix}`,
    `  id: ${address(row)}`,
    ...(row.model ? [`  model: ${literalModel(row.model)}`] : []),
    ...(row.title ? [`  title: ${row.title}`] : []),
    ...(row.lastAssistantMessage?.trim()
      ? [`  last reply: ${oneLine(row.lastAssistantMessage)}`]
      : [])
  ].join('\n')
}
