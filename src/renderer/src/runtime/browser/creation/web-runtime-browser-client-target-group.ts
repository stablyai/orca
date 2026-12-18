import { BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { AppState } from '@/store/types'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { CreateWebRuntimeSessionBrowserTabArgs } from './web-runtime-browser-creation-context'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'

/** Frame-drawn hosts create the split group on the server; window-owned layouts split locally. */
export function pairedBrowserHostSupportsGroupSplit(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  environmentId: string,
  worktreeId: string
): boolean {
  if (!isFrameDrawnServerWorkspace(environmentId, worktreeId)) {
    return true
  }
  const capabilities =
    runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, environmentId)?.status
      ?.capabilities ?? []
  return capabilities.includes(BROWSER_TAB_CREATE_GROUP_SPLIT_RUNTIME_CAPABILITY)
}

/** Pass splits through to staging so a pane is never created apart from its tab. */
export function resolveWebRuntimeBrowserClientTargetGroup(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  request: { workspaceId: string; targetGroupId?: string; split?: TabSplitTarget },
  environmentId: string
): Pick<CreateWebRuntimeSessionBrowserTabArgs, 'targetGroupId' | 'clientTargetGroupId' | 'split'> {
  if (request.split && isWebRuntimeSessionActive(environmentId)) {
    if (pairedBrowserHostSupportsGroupSplit(state, environmentId, request.workspaceId)) {
      return { split: { ...request.split, activate: request.split.activate ?? false } }
    }
    const fallbackGroupId = request.targetGroupId ?? request.split.sourceGroupId
    return {
      targetGroupId: fallbackGroupId,
      ...(fallbackGroupId ? { clientTargetGroupId: fallbackGroupId } : {})
    }
  }
  return {
    targetGroupId: request.targetGroupId,
    // Client placement survives older hosts publishing a page before the create response.
    ...(request.targetGroupId ? { clientTargetGroupId: request.targetGroupId } : {})
  }
}
