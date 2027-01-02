import type { RuntimeMobileSessionTabMove } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '../../../store/index'
import { isWebRuntimeSessionActive } from '../identity/web-runtime-session-environment'
import { moveWebRuntimeSessionTab } from '../actions/web-runtime-session-tab-move'
import { isTabUnplacedByServerFrames } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import {
  beginWebSessionTerminalUserMove,
  noteWebSessionTerminalUserMove
} from '../../hosted-terminals/placement/web-session-terminal-placement'

export { beginWebSessionTerminalUserMove }

export function mirrorWebRuntimeTabMove(
  args: RuntimeMobileSessionTabMove & {
    worktreeId: string
  },
  /** The host refused the move, or never answered. */
  onFailed?: () => void
): void {
  noteWebSessionTerminalUserMove(args.worktreeId, args.tabId)
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
    useAppStore.getState(),
    args.worktreeId
  )
  if (!isWebRuntimeSessionActive(environmentId)) {
    return
  }
  // Desktop-only tabs move locally; server frames cannot place tabs the server never owned.
  if (isTabUnplacedByServerFrames(args.worktreeId, args.tabId)) {
    return
  }
  void moveWebRuntimeSessionTab({
    ...args,
    environmentId,
    onFailed
  })
}
