import { statSync, type BigIntStats } from 'node:fs'
import {
  adoptedSourceChanged,
  sameAdoptedInode,
  sameAdoptedTimes,
  type AdoptedSourceWitness
} from './history-import/journal-adopted-source-witness'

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
    current.size < witness.provedSize ||
    (current.size === witness.provedSize && !sameAdoptedTimes(current, witness))
  ) {
    throw adoptedSourceChanged()
  }
}
