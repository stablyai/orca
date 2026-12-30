/**
 * The terminal gate for a planned move: main's facts, read after a census of the daemon's running
 * sessions, plus automation runs the export holds back. One place, so the preview and the start
 * judge a scope the same way.
 */
import type { WslMoveDriverDeps, WslMoveTerminalScope } from '../execution/wsl-move-driver-ports'
import { withWslMoveInFlightAutomationRuns } from './wsl-move-in-flight-automations'
import { assessWslMoveTerminals, type WslMoveGateVerdict } from './wsl-move-terminal-gate'

/** The blocker id of a daemon census that did not answer in time. */
export const WSL_MOVE_TERMINAL_CENSUS_ID = 'terminal-census'

export async function assessWslMoveScopeTerminals(
  deps: Pick<WslMoveDriverDeps, 'gateInputs' | 'refreshTerminals'>,
  scope: WslMoveTerminalScope,
  exported: { inFlightAutomationRunIds: readonly string[] }
): Promise<WslMoveGateVerdict> {
  // After a relaunch the window restores panes before main attaches them; the census records the
  // daemon's sessions so a busy one is judged like any other, and an idle one is slept with its
  // history by the pause. A census past its deadline defers this attempt as one terminal Orca
  // cannot check: guessing would let the pause end a restored pane's work unseen.
  // A missing census port is a failed census, never a pass.
  const refreshed = await Promise.resolve()
    .then(() => deps.refreshTerminals())
    .then((answered) => answered === true)
    .catch(() => false)
  const inputs = withWslMoveInFlightAutomationRuns(await deps.gateInputs(scope), exported)
  return assessWslMoveTerminals(
    refreshed
      ? inputs
      : {
          ...inputs,
          panes: [
            ...inputs.panes,
            {
              paneKey: WSL_MOVE_TERMINAL_CENSUS_ID,
              foreground: 'unverifiable',
              cause: 'list_silent',
              scrollbackBytes: 0
            }
          ]
        }
  )
}
