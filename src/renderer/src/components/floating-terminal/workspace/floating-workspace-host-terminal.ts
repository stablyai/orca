import { runtimeHostPlatform } from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { TerminalCreationExecutionFacts } from '@/store/terminals/terminal-contracts'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeTerminalSummaryWithoutPreview } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import { hasClosedTerminalTabRecord } from '#shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { isValidHostTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'

/**
 * A server finds a pane again only by its own tab and pane ids, so its terminal opens here only when a
 * tab can carry both (an orphaned terminal has neither) and this window neither holds nor closed that tab id.
 */
export function canOpenHostTerminal(
  state: Pick<AppState, 'tabsByWorktree' | 'closedTerminalTabTombstonesByTabId'>,
  { tabId, leafId }: Pick<RuntimeTerminalSummaryWithoutPreview, 'tabId' | 'leafId'>
): boolean {
  return (
    isValidHostTerminalTabId(tabId) &&
    isTerminalLeafId(leafId) &&
    !hasClosedTerminalTabRecord(state.closedTerminalTabTombstonesByTabId, tabId) &&
    !ownWorkspaceValues(state.tabsByWorktree).some((tabs) => tabs.some((tab) => tab.id === tabId))
  )
}

/**
 * Creation facts for a floating tab on a paired Orca server; null keeps the tab on this computer.
 * No directory rides along: the server starts the tab in its own floating directory, since this
 * client's directory and trusted folders name paths on this computer only.
 */
export function floatingWorkspaceHostExecutionFacts(
  statuses: RuntimeStatuses,
  hostId: string | null | undefined
): TerminalCreationExecutionFacts | null {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return null
  }
  return {
    hostId: host.id,
    connectionId: null,
    platform: runtimeHostPlatform(statuses, host.environmentId),
    isRemote: true,
    isWsl: false
  }
}
