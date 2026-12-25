import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'

import {
  isDeliberateTerminalExit,
  resolveProcessExitCause,
  type TerminalExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { closedPaneOfExitedPty, type ClosedPaneOfExit } from './closed-pane-of-exited-pty'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  isReplacedIntentionalStop,
  type TerminalIntentionalStopKind,
  type TerminalIntentionalStops
} from '../stop/terminal-intentional-stops'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { PtyPane } from '../surface/pty-pane-query'
import type { RuntimeTerminalResolvePane } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

export type PtyExitFactsHost = {
  getStore(): RuntimeStore | null
  resolveTerminalPane(paneKey: string): RuntimeTerminalResolvePane
  paneOf(pty: RuntimePtyWorktreeRecord): PtyPane
  tryGetSessionHostId(worktreeId: string): WorkspaceSessionPartitionId | null
}

/** What a PTY's exit says about its pane and why it ended. */
export class PtyExitFacts {
  constructor(
    private readonly host: PtyExitFactsHost,
    private readonly intentionalStops: Pick<TerminalIntentionalStops, 'stoppedForMissingWorktree'>
  ) {}

  /** Another process, or a later incarnation of this one, already runs in the pane; with no
   *  `ptyId`, any connected process does. */
  paneHasSuccessorProcess(
    paneKey: string,
    ptyId: string | null,
    exitIncarnationId: PtyIncarnationId | undefined
  ): boolean {
    try {
      const current = this.host.resolveTerminalPane(paneKey)
      if (ptyId === null) {
        // A slept or host-lost terminal stays recorded in its pane, disconnected: no reader.
        return Boolean(current.ptyId && current.connected !== false)
      }
      return Boolean(
        current.ptyId &&
        (current.ptyId !== ptyId ||
          (exitIncarnationId &&
            current.incarnationId &&
            current.incarnationId !== exitIncarnationId))
      )
    } catch {
      // A closed pane has no successor process to protect.
      return false
    }
  }

  /** Orca's own stop, to replace the terminal or because its worktree is gone: no one asked to close it. */
  stoppedUnasked(
    stops: readonly TerminalIntentionalStopKind[],
    pty: RuntimePtyWorktreeRecord | undefined
  ): boolean {
    return (
      isReplacedIntentionalStop(stops) ||
      (pty !== undefined &&
        this.intentionalStops.stoppedForMissingWorktree(pty.ptyId, pty.incarnationId))
    )
  }

  /** Why a worker's process ended, for its Dispatch: a stop Orca made unasked reads as what the host
   *  saw, or as the end its exit code proves. */
  workerExitCause(
    pty: RuntimePtyWorktreeRecord | undefined,
    stops: readonly TerminalIntentionalStopKind[],
    cause: TerminalExitCause,
    observed: TerminalExitCause,
    exitCode: number
  ): TerminalExitCause {
    if (!isDeliberateTerminalExit(cause) || !this.stoppedUnasked(stops, pty)) {
      return cause
    }
    return isDeliberateTerminalExit(observed) ? resolveProcessExitCause({ exitCode }) : observed
  }

  /** The pane main's close already dropped, from its closed-pane record; null while main holds it. */
  closedPane(
    pty: RuntimePtyWorktreeRecord | undefined,
    exitIncarnationId: PtyIncarnationId | undefined
  ): ClosedPaneOfExit | null {
    if (!pty || this.host.paneOf(pty).paneKey) {
      return null
    }
    return closedPaneOfExitedPty(
      this.host.getStore(),
      this.host.tryGetSessionHostId(pty.worktreeId),
      pty,
      exitIncarnationId ?? pty.incarnationId
    )
  }
}
