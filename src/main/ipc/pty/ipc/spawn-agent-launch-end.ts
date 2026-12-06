import {
  endPaneAgentLaunch as endLaunch,
  type PaneAgentLaunchEnd
} from '../../../agent-launch/pane-agent-launch-lifecycle'
import type { PtyIpcSpawnState } from './spawn-state'

export function endPaneAgentLaunch(ctx: PtyIpcSpawnState, end: PaneAgentLaunchEnd): Error | null {
  const launch = ctx.paneAgentLaunch
  ctx.paneAgentLaunch = null
  return endLaunch(launch, end)
}
