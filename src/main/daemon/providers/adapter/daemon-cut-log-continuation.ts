import type { ColdRestoreDetection } from '../../history/restoration/terminal-history-cold-restore-info'
import { DRAINED_RECORDS_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

/** An app that died in the middle of an append leaves a log the running shell's next full save can join.
 *  Older daemons do not say what they drained, so their save would hold the live screen alone. */
export function canContinueCutLog(
  detection: ColdRestoreDetection,
  protocolVersion: number
): boolean {
  return (
    detection.status === 'restored' &&
    detection.isOnlyCutShort === true &&
    !detection.couldNotRead &&
    protocolVersion >= DRAINED_RECORDS_PROTOCOL_VERSION
  )
}
