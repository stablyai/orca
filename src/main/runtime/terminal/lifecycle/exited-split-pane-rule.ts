// Apply the window's split-pane exit rule in main, including headless exits.

import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalRunFactsRegister } from './terminal-run-facts'
import {
  isProvenProcessExit,
  UNVERIFIED_PROCESS_EXIT_CODE
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { shouldKeepProvenExitedPane } from '../../../../shared/workspace-layout/commands/exited-pane-retention'

export type ExitedSplitPaneFacts = {
  exitCode: number
  /** The process ran on this host, not over SSH. */
  local: boolean
  /** This main started the process for its pane, rather than reattaching or adopting it. */
  freshSpawn: boolean
  inputSeen: boolean
  outputSeen: boolean
  /** A client's view of the pane was showing when it ended. */
  shown: boolean
}

/** Keep unverified exits and untouched fresh startup failures/newborns; close interactive exits and dead reattaches. */
export function exitedSplitPaneOutcome(
  facts: ExitedSplitPaneFacts,
  lastPane = false
): 'close' | 'keep' {
  if (!isProvenProcessExit(facts.exitCode)) {
    return 'keep'
  }
  return shouldKeepProvenExitedPane({
    exitCode: facts.exitCode,
    local: facts.local,
    freshSpawn: facts.freshSpawn,
    userInputSeen: facts.inputSeen,
    solePane: lastPane,
    silentNewbornSplit: facts.shown && !facts.outputSeen
  })
    ? 'keep'
    : 'close'
}

/** What main knows about the run that ended, read before its records are cleared. */
export function exitedSplitPaneFacts(
  runs: Pick<TerminalRunFactsRegister, 'read' | 'readLastDrivingInputAt'>,
  pty:
    | Pick<RuntimePtyWorktreeRecord, 'incarnationId' | 'lastOutputAt' | 'connectionId'>
    | undefined,
  ptyId: string,
  exitCode: number,
  options: { viewShown?: boolean }
): ExitedSplitPaneFacts {
  const run = runs.read(ptyId, pty?.incarnationId)
  return {
    // node-pty can report no code at all (its socket closed): that is lost contact, not a finish.
    exitCode: Number.isFinite(exitCode) ? exitCode : UNVERIFIED_PROCESS_EXIT_CODE,
    local: pty?.connectionId == null,
    freshSpawn: run.freshSpawn,
    // Excludes Orca's own 'launch' writes so untouched startup failures stay visible for diagnostics.
    inputSeen: run.firstUserInputAt !== null || runs.readLastDrivingInputAt(ptyId) !== null,
    outputSeen: pty?.lastOutputAt != null,
    shown: options.viewShown === true
  }
}
