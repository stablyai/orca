import type { AppState } from '@/store/types'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { OfficeSession } from '../../../../shared/offices/office-record'
import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'

type Projection = AppState['agentStatusByPaneKey']['projection']
type StatusEntry = NonNullable<ReturnType<Projection['row']>>['entry']

/**
 * The pane a session reports its status on: its chat's pane, or the agent row its terminal tab
 * owns. Empty when a terminal's agent has not reported yet.
 */
export function officeSessionPaneKey(projection: Projection, session: OfficeSession): string {
  const terminalTabId = session.terminalTabId
  if (!terminalTabId) {
    return chatPaneKey(session.sessionId)
  }
  return (
    projection.display
      .roots(session.worktreeId)
      .find((key) => projection.row(key)?.tab.id === terminalTabId) ?? ''
  )
}

/** The agent's latest words in a status entry; a tool's output stands in only once a turn completed. */
export function officeStatusReply(entry: StatusEntry | undefined): string {
  if (!entry) {
    return ''
  }
  return entry.lastAssistantMessageIsToolOutput
    ? (entry.lastCompletedAssistantMessage ?? '')
    : entry.lastAssistantMessage || entry.lastCompletedAssistantMessage || ''
}

/** What a session said last, read from its status pane. */
export function officeSessionReply(projection: Projection, session: OfficeSession): string {
  const paneKey = officeSessionPaneKey(projection, session)
  return paneKey ? officeStatusReply(projection.row(paneKey)?.entry) : ''
}

/** The terminal tab a web-hosted launch reports once its host created it; a replay may name it only on its outcome. */
export function officeCompletionTabId(done: AgentTerminalLaunchCompletion): string | undefined {
  if (done.outcome.status !== 'created') {
    return undefined
  }
  return done.tabId ?? done.outcome.mirroredTabId
}
