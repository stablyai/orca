/**
 * An automation whose run is still in flight can't move yet, but it can once the run ends: the
 * export leaves it out of its refusal and names the runs, and the move waits on them as the
 * terminal gate's `automation-running` blocker. The gate finds most of them itself; this covers
 * the runs it can't place in the scope (a run with no workspace, or one of an automation that
 * targets the project another way), which would otherwise park the distro for good.
 */
import type { WslMoveGateBlocker, WslMoveGateInputs } from './wsl-move-terminal-gate'

type InFlight = { inFlightAutomationRunIds: readonly string[] }

export function withWslMoveInFlightAutomationRuns(
  inputs: WslMoveGateInputs,
  exported: InFlight
): WslMoveGateInputs {
  const extra = exported.inFlightAutomationRunIds.filter(
    (id) => !inputs.runningAutomationRunIds.includes(id)
  )
  return extra.length > 0
    ? { ...inputs, runningAutomationRunIds: [...inputs.runningAutomationRunIds, ...extra] }
    : inputs
}

export function wslMoveInFlightAutomationBlockers(exported: InFlight): WslMoveGateBlocker[] {
  return exported.inFlightAutomationRunIds.length > 0
    ? [
        {
          kind: 'automation-running',
          ids: [...exported.inFlightAutomationRunIds],
          actions: ['wait', 'skip-project']
        }
      ]
    : []
}
