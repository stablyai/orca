import { resolveEarlyPaneKey as resolvePaneCoordinates } from '../pane/spawn-pane-coordinates'
import { resolveAgentLaunchPaneVerdict } from '../../../agent-launch/agent-launch-pane-attachment'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { agentLaunchPaneLiveness } from '../pane/agent-launch-pane-evidence'
import type { PtyIpcSpawnState } from './spawn-state'
import type { PtySpawnIpcArgs } from '../spawn/spawn-types'

export function resolveEarlyPaneKey(args: PtySpawnIpcArgs): string | null {
  return typeof args.worktreeId === 'string' ? resolvePaneCoordinates(args) : null
}

export async function checkPtyIpcLaunchPane(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  // Launch panes adopt their agent instead of starting a shell; explicit restarts already own the reservation.
  const launchPaneKey = ctx.paneSpawnReservation ? null : resolveEarlyPaneKey(args)
  const launchVerdict =
    launchPaneKey && args.worktreeId && args.tabId && args.leafId
      ? resolveAgentLaunchPaneVerdict(
          { worktreeId: args.worktreeId, paneKey: launchPaneKey },
          agentLaunchPaneLiveness(ctx.deps, {
            worktreeId: args.worktreeId,
            tabId: args.tabId,
            leafId: args.leafId,
            connectionId: args.connectionId
          })
        )
      : null
  if (launchVerdict && args.worktreeId && args.tabId && args.leafId) {
    const verdict = await launchVerdict
    ctx.deps.runtime?.parts.window.reportAgentLaunchPaneVerdict(
      { worktreeId: args.worktreeId, tabId: args.tabId, leafId: args.leafId },
      verdict
    )
    if (verdict.kind !== 'proceed') {
      throw new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
    }
  }
}
