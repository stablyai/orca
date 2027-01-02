import { isAgentSessionClaimedSpawnResult } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { PtyAttachScreen } from '../../../providers/pty/events'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import { parseTerminalKittyKeyboardFlags } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { withSnapshotCoverage } from './daemon-pty-provider-sequence'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

export function daemonSpawnResultIdentity(
  result: CreateOrAttachResult
): Pick<PtySpawnResult, 'incarnationId' | 'agentSessionEnsure' | 'launchAgent' | 'launchNote'> {
  return {
    ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(result.launchAgent ? { launchAgent: result.launchAgent } : {}),
    ...(result.launchNote !== undefined ? { launchNote: result.launchNote } : {})
  }
}

export function daemonReattachSnapshotFields(
  reattachSnapshot: TerminalSnapshot,
  providerSequence: PtySpawnResult['providerSequence']
): Partial<PtySpawnResult> {
  const isAltScreen = reattachSnapshot.modes.alternateScreen
  const snapshotPrefix = reattachSnapshot.scrollbackAnsi + reattachSnapshot.rehydrateSequences
  const snapshotFrame = reattachSnapshot.snapshotAnsi
  const kittyKeyboardFlags = parseTerminalKittyKeyboardFlags(
    reattachSnapshot.modes.kittyKeyboardFlags
  )
  return {
    snapshot: snapshotPrefix + snapshotFrame,
    snapshotCols: reattachSnapshot.cols,
    snapshotRows: reattachSnapshot.rows,
    ...(isAltScreen && snapshotFrame && reattachSnapshot.frameRestoreAnsi
      ? {
          snapshotPrefixAnsi: snapshotPrefix,
          snapshotFrameAnsi: snapshotFrame,
          snapshotFrameRestoreAnsi: reattachSnapshot.frameRestoreAnsi
        }
      : {}),
    ...(providerSequence
      ? { providerSequence: withSnapshotCoverage(providerSequence, reattachSnapshot) }
      : {}),
    ...(kittyKeyboardFlags !== undefined ? { snapshotKittyKeyboardFlags: kittyKeyboardFlags } : {}),
    ...(reattachSnapshot.terminalOwner
      ? { snapshotTerminalOwner: reattachSnapshot.terminalOwner }
      : {}),
    isAlternateScreen: isAltScreen,
    ...(reattachSnapshot.lastTitle ? { lastTitle: reattachSnapshot.lastTitle } : {}),
    ...(reattachSnapshot.pendingEscapeTailAnsi
      ? { pendingEscapeTailAnsi: reattachSnapshot.pendingEscapeTailAnsi }
      : {})
  }
}

export function daemonAttachScreen(
  id: string,
  { isNew, snapshot, agentSessionEnsure: claim }: CreateOrAttachResult,
  connection: number | undefined,
  claimRequested: boolean
): PtyAttachScreen | undefined {
  const claimedHere = isAgentSessionClaimedSpawnResult(claim) && claim.owner.ptyId === id
  if (isNew || !snapshot || ((claimRequested || claim) && !claimedHere)) {
    return
  }
  return {
    data: snapshot.scrollbackAnsi + snapshot.rehydrateSequences + snapshot.snapshotAnsi,
    cols: snapshot.cols,
    rows: snapshot.rows,
    connection,
    pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi,
    kittyKeyboardFlags: parseTerminalKittyKeyboardFlags(snapshot.modes.kittyKeyboardFlags),
    terminalOwner: snapshot.terminalOwner,
    providerSeq: snapshot.outputSequence
  }
}
