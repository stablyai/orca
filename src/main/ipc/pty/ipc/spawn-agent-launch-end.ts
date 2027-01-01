import {
  endPaneAgentLaunch as endLaunch,
  type PaneAgentLaunchEnd
} from '../../../agent-launch/pane-agent-launch-lifecycle'
import type { PtyIpcSpawnState } from './spawn-state'

export function endPaneAgentLaunch(ctx: PtyIpcSpawnState, end: PaneAgentLaunchEnd): Error | null {
  const launch = ctx.paneAgentLaunch
  ctx.paneAgentLaunch = null
  const followup = ctx.startupFollowup
  ctx.startupFollowup = undefined
  const error = endLaunch(launch, end)
  if (
    !launch ||
    !('started' in end) ||
    !followup ||
    launch.running.closedByUser() ||
    ctx.result.isReattach === true ||
    ctx.stablePaneOwner !== null
  ) {
    return error
  }
  const handle = launch.runtime.parts.records.getTerminalHandleForPaneKey(launch.paneKey)
  if (handle) {
    void launch.runtime.parts.startupPrompts.deliverStartupFollowup(handle, followup, {
      assertBeforePromptWrite: launch.refuseIfClosed,
      ...(followup.agent === 'gajae-code' && end.ptyId && end.incarnationId
        ? { terminalCreation: { handle, ptyId: end.ptyId, incarnationId: end.incarnationId } }
        : {})
    })
  }
  return error
}
