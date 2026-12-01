import type { BigIntStats } from 'node:fs'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'

export type AdoptedSourceIdentity = Pick<BigIntStats, 'dev' | 'ino' | 'mtimeNs' | 'ctimeNs'>

export type AdoptedSourceWitness = AdoptedSourceIdentity & {
  path: string
  provedSize: bigint
}

export type AdoptedHistoryInstall = {
  witness: AdoptedSourceWitness
  cursor: AgentJournalCursor
  cancelled: Int32Array<SharedArrayBuffer>
}

export const ADOPTED_SOURCE_CHANGED = 'ERR_ORCA_ADOPTED_SOURCE_CHANGED'
export const ADOPTED_DESTINATION_CHANGED = 'ERR_ORCA_ADOPTED_DESTINATION_CHANGED'

export function adoptedSourceChanged() {
  return Object.assign(new Error('The saved conversation changed while it was being imported.'), {
    code: ADOPTED_SOURCE_CHANGED
  })
}

export function sameAdoptedInode(a: AdoptedSourceIdentity, b: AdoptedSourceIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

export function sameAdoptedTimes(a: AdoptedSourceIdentity, b: AdoptedSourceIdentity): boolean {
  return a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

export function assertAdoptedImportActive(install: AdoptedHistoryInstall | undefined): void {
  if (install && Atomics.load(install.cancelled, 0) !== 0) {
    throw new Error('The saved conversation import was cancelled.')
  }
}

export function decodeAdoptedReplacementItems(
  items: readonly JournalReplacementItem[],
  encodedItems?: Uint8Array
): readonly JournalReplacementItem[] {
  if (!encodedItems) {
    return items
  }
  const parsed: unknown = JSON.parse(
    Buffer.from(encodedItems.buffer, encodedItems.byteOffset, encodedItems.byteLength).toString(
      'utf8'
    )
  )
  if (!Array.isArray(parsed)) {
    throw new Error('The saved conversation payload could not be decoded.')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: producer serialized JournalReplacementItem[].
  return parsed as readonly JournalReplacementItem[]
}
