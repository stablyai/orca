import {
  AGENT_LAUNCH_PANE_REFUSED_CODE,
  type AgentLaunchPaneAddress,
  type AgentLaunchPaneVerdict
} from '#shared/agent-launch/contracts/agent-launch-pane-verdict'
import {
  forgetFailedAgentLaunches,
  resolveAgentLaunchPaneVerdict
} from '../../../agent-launch/agent-launch-pane-attachment'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RestoredPane, RestoredPaneTrigger, StartedPty } from './restored-pane-start'

export type PaneLaunchReads = {
  getLivePtyIdForPaneKey(paneKey: string): string | null
  reportAgentLaunchPaneVerdict(pane: AgentLaunchPaneAddress, verdict: AgentLaunchPaneVerdict): void
}

/** A launch that laid out this pane spawns its own agent there; main's start of the pane waits for it rather than racing a second agent in. */
export async function startPaneBehindLaunch(
  runtime: PaneLaunchReads,
  target: RestoredPane,
  trigger: RestoredPaneTrigger,
  start: () => Promise<StartedPty>
): Promise<StartedPty> {
  // As the window's spawn gate: an explicit Restart replaces the pane's terminal rather than waiting on its launch.
  if (trigger.trackAsWindowStart) {
    const started = await start()
    // Its agent replaces a failed launch's, so later starts of the pane (wake, mail, CLI) are not refused.
    forgetFailedAgentLaunches(target.worktreeId, { kind: 'pane', ...target })
    return started
  }
  const paneKey = makePaneKey(target.tabId, target.leafId)
  const launch = resolveAgentLaunchPaneVerdict(
    { worktreeId: target.worktreeId, paneKey },
    (key) => runtime.getLivePtyIdForPaneKey(key) !== null
  )
  if (launch) {
    const verdict = await launch
    // As the window's spawn gate: the view hears the launch's outcome, not only a refusal.
    runtime.reportAgentLaunchPaneVerdict(target, verdict)
    if (verdict.kind !== 'proceed') {
      throw new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
    }
    const launched = runtime.getLivePtyIdForPaneKey(paneKey)
    if (launched) {
      return { id: launched }
    }
  }
  return start()
}
