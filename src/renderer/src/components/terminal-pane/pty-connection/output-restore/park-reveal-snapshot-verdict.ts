import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { RESET_GRAPHIC_RENDITION } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { redactPtyIdForDiagnostics } from '../../../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { writeTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import type { PtyBufferSnapshot } from '../../pty-transport/pty-transport-types'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { PARK_REVEAL_NO_HOST_IMAGE_WARNING } from './hidden-output-restore-limits'
import type { HiddenOutputSnapshotResult } from './hidden-output-snapshot-serialize'

/** Which restore budget an unverifiable probe is charged to; null when the loop keeps its own count (legacy hosts). */
export type ParkRevealRetryLedger = 'host' | 'local' | null

/** The explicit answer that closed the door: only these two ever reach `no-host-image`. */
export type ParkRevealNoHostImageReason = 'permanently-unavailable' | 'unavailable'

/** Only host-snapshot proves content; unverifiable never means empty, and no-host-image requires an explicit host verdict (docs/agents-md-refs/ssh-execution-boundary.md). */
export type ParkRevealSnapshotVerdict =
  | { kind: 'host-snapshot'; snapshot: PtyBufferSnapshot }
  /** Timeout, host declined for now, local request-lane gate, or an imageless success. */
  | { kind: 'unverifiable'; ledger: ParkRevealRetryLedger }
  /** The host answered, and repeating this request can never yield the buffer. */
  | { kind: 'no-host-image'; reason: ParkRevealNoHostImageReason }

export function classifyParkRevealSnapshot(
  result: HiddenOutputSnapshotResult,
  ptyId: string
): ParkRevealSnapshotVerdict {
  switch (result.kind) {
    case 'snapshot': {
      const { snapshot } = result
      // Remote imageless success can precede hydration and must not erase local output; local main’s empty model is authoritative.
      const carriesNoImage =
        isRemoteRuntimePtyId(ptyId) &&
        snapshot.alternateScreen !== true &&
        snapshot.data === '' &&
        !snapshot.scrollbackAnsi
      return carriesNoImage
        ? { kind: 'unverifiable', ledger: 'host' }
        : { kind: 'host-snapshot', snapshot }
    }
    case 'retry-worthy':
      return { kind: 'unverifiable', ledger: result.source }
    case 'unknown-legacy-host':
      return { kind: 'unverifiable', ledger: null }
    case 'permanently-unavailable':
    case 'unavailable':
      return { kind: 'no-host-image', reason: result.kind }
  }
}

export type ParkRevealSnapshotVerdictMembers = {
  retryUnverifiableParkRevealSnapshot: (ptyId: string, ledger: ParkRevealRetryLedger) => boolean
  warnParkRevealNoHostImage: (ptyId: string, reason: ParkRevealNoHostImageReason) => boolean
}

type ParkRevealSnapshotVerdictSession = PaneSessionBase &
  ParkRevealSnapshotVerdictMembers &
  Pick<
    ConnectPanePtySession,
    | 'canUseHiddenOutputSnapshot'
    | 'hiddenOutputRestoreRemoteOutcomeAttempts'
    | 'hiddenOutputRestoreLocalGateAttempts'
    | 'markHiddenOutputRestoreNeeded'
    | 'beforeTerminalOutputWrite'
    | 'requestRemoteProgramRedraw'
  >

export function bindParkRevealSnapshotVerdictActions(
  session: ParkRevealSnapshotVerdictSession
): void {
  // Reuse the restore loop’s budgets, repaint and loss disclosure; a second retry loop would double its bounds.
  session.retryUnverifiableParkRevealSnapshot = function (
    ptyId: string,
    ledger: ParkRevealRetryLedger
  ): boolean {
    if (
      session.disposed ||
      session.transport.getPtyId() !== ptyId ||
      !session.canUseHiddenOutputSnapshot(ptyId)
    ) {
      return false
    }
    // Charge the reveal's own probe so the shared budget counts it: 1 + 6 = 7 host requests.
    if (ledger === 'host') {
      session.hiddenOutputRestoreRemoteOutcomeAttempts += 1
    } else if (ledger === 'local') {
      session.hiddenOutputRestoreLocalGateAttempts += 1
    }
    recordTerminalFreezeBreadcrumb('park-reveal-unverifiable', {
      id: redactPtyIdForDiagnostics(ptyId),
      ledger: ledger ?? 'none'
    })
    session.markHiddenOutputRestoreNeeded()
    return true
  }

  // Disclose permanent remote image loss; local main is authoritative and its pane’s layout copy remains available.
  session.warnParkRevealNoHostImage = function (
    ptyId: string,
    reason: ParkRevealNoHostImageReason
  ): boolean {
    recordTerminalFreezeBreadcrumb('park-reveal-no-host-image', {
      id: redactPtyIdForDiagnostics(ptyId),
      reason
    })
    if (
      !isRemoteRuntimePtyId(ptyId) ||
      session.disposed ||
      session.transport.getPtyId() !== ptyId
    ) {
      return false
    }
    // Reset only the pen; CAN would abort a subscribe-time escape tail awaiting live continuation.
    writeTerminalOutput(
      session.pane.terminal,
      `${RESET_GRAPHIC_RENDITION}${PARK_REVEAL_NO_HOST_IMAGE_WARNING}`,
      { foreground: true, beforeWrite: session.beforeTerminalOutputWrite }
    )
    session.requestRemoteProgramRedraw('park-reveal-no-host-image')
    return true
  }
}
