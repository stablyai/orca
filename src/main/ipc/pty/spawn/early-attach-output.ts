import type { EarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import { renumberUnsentPtyOutput } from '../../../pty/delivery/visibility-state'

/**
 * Places output that beat a first reattach's reply against its snapshot; undefined unless certain.
 * Call in the same step as the renumbering, or output sent in between carries the wrong number.
 */
export function matchEarlyAttachOutput(
  result: Pick<PtySpawnResult, 'id' | 'providerSequence' | 'snapshotKittyKeyboardFlags'>,
  sequence: { beforeSpawn: number; beforeMatch: number; matched: number | undefined }
): EarlyAttachOutput | undefined {
  const { providerSequence } = result
  const { beforeSpawn, beforeMatch, matched } = sequence
  if (providerSequence?.generation !== 'continued' || matched === undefined) {
    return undefined
  }
  const lead = providerSnapshotLead(providerSequence)
  const shift = matched - beforeMatch
  // Output from before the spawn may not start at the attach point, so its place is unknown.
  if (lead === 0 || beforeSpawn !== 0 || beforeMatch === 0 || shift <= 0) {
    return undefined
  }
  const sentThrough = renumberUnsentPtyOutput(result.id, shift, beforeMatch)
  if (sentThrough === undefined) {
    return undefined
  }
  return {
    snapshotSeq: shift + lead,
    snapshotKittyKeyboardFlags: result.snapshotKittyKeyboardFlags,
    sentThrough,
    shift
  }
}
