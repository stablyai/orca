import type {
  TerminalTab,
  TerminalLayoutSnapshot
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { setWebRuntimeTabProps } from './web-runtime-tab-properties'

// Push remote names to their owner so CLI, phones and other desktops agree (#29975).
// Only a name the user typed (`userRename`) renames the host agent's session too.
export function renameWebRuntimeTerminal(
  ptyId: string | null | undefined,
  title: string | null,
  userRename: boolean
): boolean {
  const remote = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
  const environmentId = remote?.environmentId?.trim()
  if (!remote || !environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return false
  }
  void window.api.runtimeEnvironments
    .call({
      selector: environmentId,
      method: 'terminal.rename',
      params: {
        terminal: remote.handle,
        title,
        ...(userRename ? {} : { recordInteraction: false })
      },
      timeoutMs: 15_000
    })
    .then((response) => {
      unwrapRuntimeRpcResult(response)
    })
    .catch((error) => {
      console.warn(
        '[web-runtime-session] failed to rename terminal:',
        error instanceof Error ? error.message : String(error)
      )
    })
  return true
}

type RenameStoreState = {
  tabsByWorktree: Record<string, TerminalTab[] | undefined>
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot | undefined>
}

/** Any remote pane of the tab names it on the host; the active one is only the first choice. */
function boundRemotePtyId(state: RenameStoreState, tab: TerminalTab): string | null {
  const candidates = [
    tab.ptyId,
    ...Object.values(state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {})
  ]
  return candidates.find((ptyId) => ptyId && parseRemoteRuntimePtyId(ptyId)) ?? null
}

/** Always rename by tab ID, even asleep/starting or with stale handles; also send by bound handle for older hosts lacking tab-ID rename. */
export function renameHostTerminalTab(
  state: RenameStoreState,
  tabId: string,
  title: string | null,
  /** The user committed this name (not an applied title). */
  byUser: boolean
): void {
  const entry = Object.entries(state.tabsByWorktree)
    .map(([worktreeId, tabs]) => ({ worktreeId, tab: tabs?.find((tab) => tab.id === tabId) }))
    .find((candidate) => candidate.tab)
  if (!entry?.tab) {
    return
  }
  // An unchanged name committed on blur renames nothing.
  const userRename = byUser && (entry.tab.customTitle ?? null) !== title
  renameWebRuntimeTerminal(boundRemotePtyId(state, entry.tab), title, userRename)
  if (isWebTerminalSurfaceTabId(tabId)) {
    setWebRuntimeTabProps({
      worktreeId: entry.worktreeId,
      tabId,
      customTitle: title,
      ...(userRename ? { userRename: true as const } : {})
    })
  }
}
