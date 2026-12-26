import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { runtimeEnvironmentIdUnlessTwin } from '../../../lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  captureRuntimeEnvironmentCall,
  isWebRuntimeSessionActive
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { isServerFrameDrawnWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { removeLayoutLeaf } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { listRemoteRuntimeSessionTabsAfterCurrentInFlight } from '../../web-session-tabs-sync/inventory/remote-runtime-session-tabs-inflight'
import {
  type MirrorRestoredTabOutcome,
  confirmMirrorRestoredTerminal,
  mirrorRestoredLeavesClosedOnHost,
  mirrorRestoredTerminalAwaitsConfirmation,
  waitForMirrorRestoredTabOutcome
} from '../recovery/panes/mirror-restored-terminal-confirmation'

function pushEnvironmentId(worktreeId: string): string | null {
  // Why: a twin's edit must not reach either host on a guess; it stays local until one is chosen.
  const environmentId = runtimeEnvironmentIdUnlessTwin(
    useAppStore.getState(),
    worktreeId,
    'push a pane layout to its host'
  )
  return environmentId && isWebRuntimeSessionActive(environmentId) ? environmentId : null
}

/** A mirror-restored tab may already be closed on the host: its pushes (renames included) wait for its first host read on this pairing. */
export function mirrorRestoredLayoutPushGate(
  worktreeId: string,
  tabId: string
): Promise<MirrorRestoredTabOutcome> | null {
  const environmentId = pushEnvironmentId(worktreeId)
  if (
    !environmentId ||
    !mirrorRestoredTerminalAwaitsConfirmation(environmentId, worktreeId, tabId)
  ) {
    return null
  }
  const outcome = waitForMirrorRestoredTabOutcome(environmentId, worktreeId, tabId)
  // Why: the push asks the host itself rather than waiting on a pane attach that may never come.
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId)
  void confirmMirrorRestoredTerminal({
    environmentId,
    worktreeId,
    tabId,
    hostTabId: toHostSessionTabId(tabId),
    leafId: undefined,
    listHostTabs: async () =>
      (
        await listRemoteRuntimeSessionTabsAfterCurrentInFlight({
          environmentId,
          worktreeId,
          load: async () => {
            const response = await callEnvironment({
              method: 'session.tabs.list',
              params: { worktree: toRuntimeWorktreeSelector(worktreeId) },
              timeoutMs: 15_000
            })
            return {
              snapshot: unwrapRuntimeRpcResult(
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.list answers with this result shape.
                response as RuntimeRpcResponse<RuntimeMobileSessionTabsResult>
              )
            }
          }
        })
      ).snapshot
  })
  return outcome
}

// Push remote geometry to its host or the next authoritative snapshot reverts it.
export async function updateWebRuntimePaneLayout(args: {
  worktreeId: string
  tabId: string
  root: TerminalPaneLayoutNode | null
  expandedLeafId: string | null
  chatLeafId?: string | null
  titlesByLeafId?: Record<string, string>
  renamedLeafIds?: string[]
}): Promise<boolean> {
  const environmentId = pushEnvironmentId(args.worktreeId)
  if (!environmentId) {
    return false
  }
  // Captured with the gate check, so a re-pair after it fails this push rather than sending it to another host.
  const callEnvironment = captureRuntimeEnvironmentCall(environmentId)
  if (mirrorRestoredTerminalAwaitsConfirmation(environmentId, args.worktreeId, args.tabId)) {
    return false
  }
  // Panes the host no longer lists leave the request; the rest of the split still pushes.
  const closed = mirrorRestoredLeavesClosedOnHost(environmentId, args.worktreeId, args.tabId)
  const root = [...closed].reduce<TerminalPaneLayoutNode | null>(
    (node, leafId) => removeLayoutLeaf(node, leafId),
    args.root
  )
  if (args.root && !root) {
    return true
  }
  const renamedLeafIds = args.renamedLeafIds?.filter((leafId) => !closed.has(leafId))
  const titlesByLeafId = args.titlesByLeafId
    ? Object.fromEntries(
        Object.entries(args.titlesByLeafId).filter(([leafId]) => !closed.has(leafId))
      )
    : undefined
  const expandedLeafId =
    args.expandedLeafId && closed.has(args.expandedLeafId) ? null : args.expandedLeafId
  // Frame-drawn geometry uses layout.apply (sizes, moves, chat pane); only rename still needs this push.
  if (!renamedLeafIds?.length && isServerFrameDrawnWorkspace(environmentId, args.worktreeId)) {
    return true
  }
  const hostTabId = isWebTerminalSurfaceTabId(args.tabId)
    ? toHostSessionTabId(args.tabId)
    : args.tabId
  try {
    const response = await callEnvironment({
      method: 'session.tabs.updatePaneLayout',
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        tabId: hostTabId,
        root,
        expandedLeafId,
        ...(args.chatLeafId !== undefined ? { chatLeafId: args.chatLeafId } : {}),
        ...(titlesByLeafId ? { titlesByLeafId } : {}),
        ...(renamedLeafIds ? { renamedLeafIds } : {})
      },
      timeoutMs: 15_000
    })
    unwrapRuntimeRpcResult(response as RuntimeRpcResponse<{ updated: true }>)
    return true
  } catch (error) {
    console.warn('[web-runtime-session] failed to update pane layout:', errorMessage(error))
    return false
  }
}
