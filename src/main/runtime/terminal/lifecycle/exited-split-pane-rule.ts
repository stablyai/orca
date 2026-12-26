// Apply the window's split-pane exit rule in main, including headless exits.

import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalRunFactsRegister } from './terminal-run-facts'
import {
  isDeliberateTerminalExit,
  isProvenProcessExit,
  UNVERIFIED_PROCESS_EXIT_CODE,
  type TerminalExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { shouldKeepProvenExitedPane } from '../../../../shared/workspace-layout/commands/exited-pane-retention'

export type ExitedSplitPaneFacts = {
  exitCode: number
  /** The process ran on this host, not over SSH. */
  local: boolean
  /** This main started the process for its pane, rather than reattaching or adopting it. */
  freshSpawn: boolean
  /** A person, or a client or agent acting for one, drove the process. */
  clientInputSeen: boolean
  /** Orca itself drove the process: a dispatched prompt, mail or a relayed message. */
  orchestrationInputSeen: boolean
  /** Orca was asked to stop the process, so its exit code is no failure. */
  stopRequested: boolean
  /** The setup auto-close clause ended the shell. */
  setupSucceeded: boolean
  outputSeen: boolean
  /** A client's view of the pane was showing when it ended. */
  shown: boolean
}

/** Keep unverified exits and untouched fresh startup failures/newborns; close interactive exits, dead reattaches and a setup that closed itself on success. */
export function exitedSplitPaneOutcome(
  facts: ExitedSplitPaneFacts,
  lastPane = false
): 'close' | 'keep' {
  if (!isProvenProcessExit(facts.exitCode)) {
    return 'keep'
  }
  if (facts.setupSucceeded) {
    return 'close'
  }
  return shouldKeepProvenExitedPane({
    exitCode: facts.exitCode,
    local: facts.local,
    freshSpawn: facts.freshSpawn,
    userInputSeen: facts.clientInputSeen || (facts.orchestrationInputSeen && facts.stopRequested),
    orchestrationInputSeen: facts.orchestrationInputSeen,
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
  options: {
    viewShown?: boolean
    stopRequested: boolean
    setupSucceeded: boolean
    cause?: TerminalExitCause
  }
): ExitedSplitPaneFacts {
  const run = runs.read(ptyId, pty?.incarnationId)
  const clientInputSeen =
    run.firstClientInputAt !== null || runs.readLastDrivingInputAt(ptyId) !== null
  return {
    // node-pty can report no code at all (its socket closed): that is lost contact, not a finish.
    exitCode: Number.isFinite(exitCode) ? exitCode : UNVERIFIED_PROCESS_EXIT_CODE,
    local: pty?.connectionId == null,
    freshSpawn: run.freshSpawn,
    // Excludes Orca's own 'launch' writes so untouched startup failures stay visible for diagnostics.
    clientInputSeen,
    orchestrationInputSeen: !clientInputSeen && run.firstUserInputAt !== null,
    // A kill sent straight to the daemon (Manage sessions) marks no request; only its cause tells.
    stopRequested:
      options.stopRequested ||
      (options.cause !== undefined && isDeliberateTerminalExit(options.cause)),
    setupSucceeded: options.setupSucceeded,
    outputSeen: pty?.lastOutputAt != null,
    shown: options.viewShown === true
  }
}
