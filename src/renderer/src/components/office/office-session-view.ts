import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { useNow } from '@/lib/window-activity/use-now'
import type { AppState } from '@/store/types'
import { useAgentPresentation } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { OfficeSession } from '../../../../shared/offices/office-record'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { findOfficeWorktree, officeRowHost } from './office-runs-in'
import { officeSessionPaneKey, officeStatusReply } from './office-session-pane'

export type OfficeSessionStatus = 'starting' | 'working' | 'needs-you' | 'done' | 'idle' | 'closed'

export type OfficeSessionView = {
  status: OfficeSessionStatus
  title: string
  /** The agent's latest words, when its status feed carried them. */
  reply: string
}

/** A session with no status yet reads as starting for this long after it was started. */
const STARTING_WINDOW_MS = 2 * 60_000
const SEPARATOR = '\u0001'

function sessionTab(state: AppState, session: OfficeSession): Tab | null {
  return (
    (state.unifiedTabsByWorktree[session.worktreeId] ?? []).find((tab) =>
      session.terminalTabId
        ? tab.id === session.terminalTabId
        : tab.contentType === 'agent-session' && tab.entityId === session.sessionId
    ) ?? null
  )
}

/** The tab in front in a workspace: its active group and that group's active tab. */
function frontTab(state: AppState, worktreeId: string): string {
  const groupId = state.activeGroupIdByWorktree[worktreeId] ?? ''
  const group = (state.groupsByWorktree[worktreeId] ?? []).find((g) => g.id === groupId)
  return `${groupId}${SEPARATOR}${group?.activeTabId ?? ''}`
}

/**
 * Notes whether the tab in front of the session's workspace changes while it opens, other than
 * by the session's terminal closing (which moves the front to a neighbor): that is a tab the user
 * picked there, so the office must not come back over it.
 */
function watchForPickedTab(session: OfficeSession): { picked: () => boolean; stop: () => void } {
  let picked = false
  const stop = useAppStore.subscribe((state, previous) => {
    if (picked || frontTab(state, session.worktreeId) === frontTab(previous, session.worktreeId)) {
      return
    }
    picked = !(sessionTab(previous, session) && !sessionTab(state, session))
  })
  return { picked: () => picked, stop }
}

/** Live status, name and latest reply of one session an office started. */
export function useOfficeSessionView(session: OfficeSession): OfficeSessionView {
  const now = useNow(15_000)
  const tab = useAppStore((s) => sessionTab(s, session))
  const title = useAppStore((s) =>
    tab
      ? session.terminalTabId
        ? tab.customLabel || tab.label
        : readStructuredChatTabName(tab, s)
      : ''
  )
  // A terminal agent reports status on its pane, so find the agent row its terminal tab owns.
  const terminalOpen = Boolean(tab && session.terminalTabId)
  const terminalPaneKey = useAgentPresentation(
    `roots\0${session.worktreeId}`,
    useCallback(
      (p: AppState['agentStatusByPaneKey']['projection']) =>
        terminalOpen ? officeSessionPaneKey(p, session) : '',
      [session, terminalOpen]
    ),
    terminalOpen
  )
  const paneKey = !tab
    ? ''
    : session.terminalTabId
      ? terminalPaneKey
      : chatPaneKey(session.sessionId)
  const read = useCallback(
    (projection: AppState['agentStatusByPaneKey']['projection']): string => {
      const entry = paneKey ? projection.row(paneKey)?.entry : undefined
      return entry ? `${entry.state}${SEPARATOR}${officeStatusReply(entry)}` : ''
    },
    [paneKey]
  )
  const rowFacts = useAgentPresentation(`row\0${paneKey}`, read, paneKey !== '')
  // Status pings reach the status channel; reading it too keeps the reply current mid-turn.
  const statusFacts = useAgentPresentation(`status\0${paneKey}`, read, paneKey !== '')
  const facts = statusFacts || rowFacts
  const [state = '', reply = ''] = facts ? facts.split(SEPARATOR) : []
  const status: OfficeSessionStatus = !tab
    ? 'closed'
    : state === 'working'
      ? 'working'
      : state === 'blocked' || state === 'waiting'
        ? 'needs-you'
        : state === 'done'
          ? 'done'
          : now - session.startedAt < STARTING_WINDOW_MS
            ? 'starting'
            : 'idle'
  return { status, title, reply }
}

/** Leaves the office for the session's workspace and brings the session to the front, reopening a closed chat. */
export async function openOfficeSession(session: OfficeSession): Promise<boolean> {
  const state = useAppStore.getState()
  // The host the session was started on; an older record resolves only an unambiguous workspace.
  const listed = session.executionHostId
    ? null
    : findOfficeWorktree(state, session.worktreeId, undefined)
  if (!session.executionHostId && !listed) {
    // Several hosts (or none) list this workspace, so opening it could land on another host's copy.
    return false
  }
  const executionHostId = session.executionHostId ?? (listed ? officeRowHost(listed) : undefined)
  // A closed terminal cannot reopen, so say so while the office is still in front.
  if (session.terminalTabId && !sessionTab(state, session)) {
    return false
  }
  const officeInFront = state.activeView === 'office' ? state.activeOfficeId : null
  const picks = session.terminalTabId && officeInFront ? watchForPickedTab(session) : null
  // Activation switches the view only once the workspace opens, so a refusal leaves the office in front.
  const activated = await activateWorktreeFromSidebar(session.worktreeId, executionHostId).finally(
    () => picks?.stop()
  )
  if (!activated) {
    return false
  }
  if (session.terminalTabId) {
    const after = useAppStore.getState()
    const tab = sessionTab(after, session)
    if (!tab) {
      // The terminal closed while the workspace woke. Bring the office back so its notice shows,
      // unless the user has since moved on: to another view or workspace, or to another tab here.
      if (
        officeInFront &&
        after.activeView === 'terminal' &&
        after.activeWorktreeId === session.worktreeId &&
        !picks?.picked()
      ) {
        after.openOffice(officeInFront)
      }
      return false
    }
    useAppStore.getState().activateTab(tab.id, { worktreeId: session.worktreeId })
    return true
  }
  if (
    activateStructuredAgentSessionById({
      worktreeId: session.worktreeId,
      sessionId: session.sessionId
    })
  ) {
    return true
  }
  const result = await openDesktopStructuredSession({
    kind: 'history',
    structuredSession: { sessionId: session.sessionId, workspaceId: session.worktreeId },
    agent: session.agent
  })
  return result.kind === 'opened'
}
