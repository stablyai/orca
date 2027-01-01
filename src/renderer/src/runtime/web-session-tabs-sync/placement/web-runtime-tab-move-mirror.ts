import type { RuntimeMobileSessionTabMove } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '../../../store/index'
import { isWebRuntimeSessionActive } from '../identity/web-runtime-session-environment'
import { moveWebRuntimeSessionTab } from '../actions/web-runtime-session-tab-move'
import { isTabUnplacedByServerFrames } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'

/** False when the host refused the move or never answered; true too when it is this window's alone. */
export async function mirrorWebRuntimeTabMove(
  args: RuntimeMobileSessionTabMove & {
    worktreeId: string
  }
): Promise<boolean> {
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
    useAppStore.getState(),
    args.worktreeId
  )
  if (!isWebRuntimeSessionActive(environmentId)) {
    return true
  }
  // Desktop-only tabs move locally; server frames cannot place tabs the server never owned.
  if (isTabUnplacedByServerFrames(args.worktreeId, args.tabId)) {
    return true
  }
  return moveWebRuntimeSessionTab({
    ...args,
    environmentId
  })
}
