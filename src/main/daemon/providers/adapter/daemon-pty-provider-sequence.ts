import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

/** A createOrAttach reply and the connection that answered it, which orders it against endpoint losses. */
export type CreateOrAttachReply = CreateOrAttachResult & { answeringConnection?: number }

export function providerSequenceFromCreateOrAttach(
  result: CreateOrAttachReply
): PtySpawnResult['providerSequence'] {
  // Reset replies need it too: a drop of the answering connection still owes the next attach a re-anchor.
  const connection =
    result.answeringConnection !== undefined ? { connection: result.answeringConnection } : {}
  if (result.isNew) {
    return { value: 0, generation: 'reset', ...connection }
  }
  return typeof result.snapshot?.outputSequence === 'number'
    ? { value: result.snapshot.outputSequence, generation: 'continued', ...connection }
    : undefined
}

/** Records how far a reattach's painted snapshot reaches past the attach point, so that span is cut from live. */
export function withSnapshotCoverage(
  providerSequence: NonNullable<PtySpawnResult['providerSequence']>,
  painted: { outputSequence?: number }
): NonNullable<PtySpawnResult['providerSequence']> {
  return providerSequence.generation === 'continued' &&
    typeof painted.outputSequence === 'number' &&
    painted.outputSequence > providerSequence.value
    ? { ...providerSequence, snapshotValue: painted.outputSequence }
    : providerSequence
}
