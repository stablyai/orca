// A stopped host's last frames still list a tab the user closed; drawn again, it would come back.
import type { AppState } from '@/store/types'
import { isWslOrcadEnvironmentId } from '#shared/remote-runtime/wsl-hosts/wsl-host-environment-id'
import { filterWorkspaceSessionTabs } from '#shared/workspace-session/workspace-session-tab-filter'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PairedTerminalTabCloseIntent } from '#shared/workspace-layout/terminal-surfaces/paired-terminal-tab-close-intent'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { redrawServerLayoutWorkspace } from '../../workspace-layout/server/server-layout-apply-routes'

const unanswered = new Set<string>()

const closeKey = (environmentId: string, worktreeId: string, tabId: string): string =>
  JSON.stringify([environmentId, worktreeId, toHostSessionTabId(tabId)])

export async function whileFrameDrawnCloseIsUnanswered<T>(
  environmentId: string | null,
  close: { worktreeId: string; tabId: string; reason: string },
  send: () => Promise<T>
): Promise<T> {
  if (!environmentId || close.reason !== 'user') {
    return send()
  }
  const key = closeKey(environmentId, close.worktreeId, close.tabId)
  unanswered.add(key)
  try {
    return await send()
  } finally {
    unanswered.delete(key)
  }
}

/** The server kept the tab: its frames show it again. */
export function showFrameDrawnTabAgain(
  environmentId: string,
  worktreeId: string,
  tabId: string
): void {
  unanswered.delete(closeKey(environmentId, worktreeId, tabId))
  redrawServerLayoutWorkspace(environmentId, worktreeId)
}

/** A WSL host's kept close was settled or dropped: its frames decide about the tab again. */
export function redrawAfterKeptClose(environmentId: string, worktreeId: string): void {
  if (isWslOrcadEnvironmentId(environmentId)) {
    redrawServerLayoutWorkspace(environmentId, worktreeId)
  }
}

function isCloseKept(
  intents: readonly PairedTerminalTabCloseIntent[] | undefined,
  worktreeId: string,
  tabId: string
): boolean {
  const hostTabId = toHostSessionTabId(tabId)
  return (intents ?? []).some(
    (intent) => intent.worktreeId === worktreeId && intent.hostTabIds.includes(hostTabId)
  )
}

/** A terminal tab the user closed on a stopped WSL host, or whose close never arrived there. The
 *  host's frames decide about every tab the window still draws. */
export function isClosedTerminalAwaitingHost(
  state: Pick<
    AppState,
    'pairedTerminalTabCloseIntentsByEnvironment' | 'tabsByWorktree' | 'wslHostStatuses'
  >,
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  if (
    !isWslOrcadEnvironmentId(environmentId) ||
    !isWebTerminalSurfaceTabId(tabId) ||
    (state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
  ) {
    return false
  }
  const hostState = state.wslHostStatuses[environmentId]?.state
  return (
    ((hostState === 'idle' || hostState === 'distro-stopped') &&
      unanswered.has(closeKey(environmentId, worktreeId, tabId))) ||
    isCloseKept(state.pairedTerminalTabCloseIntentsByEnvironment[environmentId], worktreeId, tabId)
  )
}

/** A saved session without the terminals whose close a WSL host still has to hear. */
export function withoutClosedWslTerminals(session: WorkspaceSessionState): WorkspaceSessionState {
  const kept = Object.entries(session.pairedTerminalTabCloseIntentsByEnvironment ?? {}).flatMap(
    ([environmentId, intents]) => (isWslOrcadEnvironmentId(environmentId) ? intents : [])
  )
  if (kept.length === 0) {
    return session
  }
  const tabsByWorktree = { ...session.tabsByWorktree }
  for (const { worktreeId } of kept) {
    const tabs = tabsByWorktree[worktreeId]
    if (tabs) {
      tabsByWorktree[worktreeId] = tabs.filter((tab) => !isCloseKept(kept, worktreeId, tab.id))
    }
  }
  return filterWorkspaceSessionTabs(
    { ...session, tabsByWorktree },
    (worktreeId, tab) => !isCloseKept(kept, worktreeId, tab.entityId)
  )
}
