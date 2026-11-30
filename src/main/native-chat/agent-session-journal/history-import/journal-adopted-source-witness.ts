import { statSync, type BigIntStats } from 'node:fs'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

export type AdoptedSourceIdentity = Pick<BigIntStats, 'dev' | 'ino' | 'mtimeNs' | 'ctimeNs'>

export type AdoptedSourceWitness = AdoptedSourceIdentity & {
  path: string
  cutoff: bigint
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

export function assertAdoptedSourceWitness(witness: AdoptedSourceWitness): void {
  let current: BigIntStats | undefined
  try {
    current = statSync(witness.path, { bigint: true, throwIfNoEntry: false })
  } catch {
    throw adoptedSourceChanged()
  }
  if (
    !current?.isFile() ||
    !sameAdoptedInode(current, witness) ||
    current.size < witness.cutoff ||
    (current.size === witness.cutoff && !sameAdoptedTimes(current, witness))
  ) {
    throw adoptedSourceChanged()
  }
}

export function assertAdoptedImportActive(install: AdoptedHistoryInstall | undefined): void {
  if (install && Atomics.load(install.cancelled, 0) !== 0) {
    throw new Error('The saved conversation import was cancelled.')
  }
}
