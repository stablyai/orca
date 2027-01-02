import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { TerminalPaneAgentIdCopy } from './terminal-pane-context-menu-types'
import type { PaneCwdMap } from '../layout/split/resolve-split-cwd'
import { copyAgentSessionContextFromPane } from '../clipboard/terminal-agent-session-context-copy'
import {
  prepareAgentSessionForkFromPane,
  type PreparedAgentSessionFork
} from '../session-fork/terminal-agent-session-fork'
import { prepareAgentSessionContinuationFromPane } from '../session-continuation/terminal-agent-session-continuation'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'

type TerminalPaneMenuAgentSessionContext = {
  paneCwdRef: React.RefObject<PaneCwdMap>
  tabId: string
  worktreeId: string
  groupId: string | null
  fallbackCwd: string
  onAgentSessionForkReady: (fork: PreparedAgentSessionFork) => void
  onAgentSessionContinuationReady: (request: AgentSessionContinuationRequest) => void
}

let latestForkRequestId = 0

const forkAgentSessionFromMenuPane = async (
  context: TerminalPaneMenuAgentSessionContext,
  pane: ManagedPane | null
): Promise<void> => {
  if (!pane) {
    return
  }
  const requestId = ++latestForkRequestId
  const initialCwd = context.paneCwdRef.current.get(pane.id)?.cwd
  const { tabId, worktreeId, groupId } = context
  const paneKey = makePaneKey(tabId, pane.leafId)
  const sourceStatus = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  const fork = await prepareAgentSessionForkFromPane({ pane, tabId, worktreeId, groupId })
  const currentState = useAppStore.getState()
  const currentStatus = currentState.agentStatusByPaneKey.get(paneKey)
  const currentSleeping = currentState.sleepingAgentSessionsByPaneKey[paneKey]
  const currentAgent = currentStatus?.agentType ?? currentSleeping?.agent
  const currentProviderSession = currentStatus?.providerSession ?? currentSleeping?.providerSession
  const sourceIdentityUnchanged =
    sourceStatus?.agentType === currentAgent &&
    agentProviderSessionsEqual(
      sourceStatus?.agentType,
      sourceStatus?.providerSession,
      currentProviderSession
    )
  const isCurrent =
    requestId === latestForkRequestId &&
    context.paneCwdRef.current.get(pane.id)?.cwd === initialCwd &&
    sourceIdentityUnchanged
  if (fork && isCurrent) {
    context.onAgentSessionForkReady(fork)
  }
}

let latestContinuationRequestId = 0

const continueAgentSessionFromMenuPane = async (
  context: TerminalPaneMenuAgentSessionContext,
  pane: ManagedPane | null
): Promise<void> => {
  if (!pane) {
    return
  }
  const requestId = ++latestContinuationRequestId
  const { tabId, worktreeId, groupId, fallbackCwd } = context
  const initialCwd = context.paneCwdRef.current.get(pane.id)?.cwd || fallbackCwd
  const request = await prepareAgentSessionContinuationFromPane({
    pane,
    tabId,
    worktreeId,
    groupId,
    workspacePath: fallbackCwd,
    initialCwd
  })
  // A closed pane or a newer hand-off click makes this lookup's result stale.
  const isCurrent =
    requestId === latestContinuationRequestId && context.paneCwdRef.current.has(pane.id)
  if (request && isCurrent) {
    context.onAgentSessionContinuationReady(request)
  }
}

// Copy standalone bounded context without fork framing or opening the fork dialog (#5020).
const copyAgentSessionContextFromMenuPane = async (pane: ManagedPane | null): Promise<void> => {
  if (!pane) {
    return
  }
  await copyAgentSessionContextFromPane(pane)
}

export function createTerminalPaneMenuAgentSessionActions({
  agentSessionContext,
  resolveMenuPane
}: {
  agentSessionContext: TerminalPaneMenuAgentSessionContext
  resolveMenuPane: () => ManagedPane | null
}) {
  const onForkAgentSession = async (): Promise<void> =>
    forkAgentSessionFromMenuPane(agentSessionContext, resolveMenuPane())

  const onContinueAgentSessionInNewSession = (): void =>
    void continueAgentSessionFromMenuPane(agentSessionContext, resolveMenuPane())

  const onCopyAgentSessionContext = async (): Promise<void> =>
    copyAgentSessionContextFromMenuPane(resolveMenuPane())
  return { onForkAgentSession, onContinueAgentSessionInNewSession, onCopyAgentSessionContext }
}

/** Copy Session ID shows whenever the pane names a provider session; Copy Orca Session ID only where
 *  the pane's host can answer (see `canPaneOfferAgentId`). */
export function terminalPaneMenuAgentIdProps(
  contextMenu: {
    onCopyAgentSessionId: () => Promise<void>
    agentIdCopy: TerminalPaneAgentIdCopy
  },
  menuAgentIds: { sessionId: string | null; agentIdAvailable: boolean }
): {
  canCopyAgentSessionId: boolean
  onCopyAgentSessionId: () => void
  agentIdCopy?: TerminalPaneAgentIdCopy
} {
  return {
    canCopyAgentSessionId: menuAgentIds.sessionId !== null,
    onCopyAgentSessionId: () => void contextMenu.onCopyAgentSessionId(),
    ...(menuAgentIds.agentIdAvailable ? { agentIdCopy: contextMenu.agentIdCopy } : {})
  }
}
