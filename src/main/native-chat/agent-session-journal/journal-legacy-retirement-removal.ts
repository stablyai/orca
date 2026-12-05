import { journalDomainDatabasePath } from './database/journal-host-database'
import type { acquireJournalLegacyFileLock } from './journal-legacy-file-lock'
import type { LegacyProofObservation } from './journal-legacy-proof'
import {
  absorbedWal,
  deletedBefore,
  legacySourceUnchanged,
  readRetirementState
} from './journal-legacy-retirement-held'
import {
  legacyCompanionsPresent,
  legacyDestinationIdentity,
  removeLeftoverLegacyCompanions
} from './journal-legacy-retirement-files'
import type { LegacySourceHeld, LegacySourceRetiring } from './journal-legacy-retirement-state'
import type {
  LegacyJournalRetirementOutcome,
  LegacyJournalRetirementReporter
} from './journal-legacy-retirement-outcome'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'

export async function absentLegacyJournalOutcome(
  filename: string,
  writer: Pick<JournalSqlOwner, 'maintain'>,
  reporter: Pick<LegacyJournalRetirementReporter, 'saved'>,
  deletes: boolean,
  signal: AbortSignal,
  removingLeftovers: () => void
): Promise<Partial<LegacyJournalRetirementOutcome>> {
  const { reported, retirement } = await readRetirementState(writer)
  signal.throwIfAborted()
  reporter.saved(reported)
  const companions = await legacyCompanionsPresent(filename)
  signal.throwIfAborted()
  if (companions) {
    if (!deletes) {
      return { outcome: 'deferred', defer: 'leftover_files' }
    }
    removingLeftovers()
    await removeLeftoverLegacyCompanions(filename, absorbedWal(retirement))
    signal.throwIfAborted()
    if (await legacyCompanionsPresent(filename)) {
      return { outcome: 'deferred', defer: 'leftover_files' }
    }
  }
  return { outcome: deletedBefore(retirement) ? 'deleted_before' : 'absent' }
}

export async function removeProvenLegacyJournal(input: {
  filename: string
  directory: string
  writer: Pick<JournalSqlOwner, 'maintain'>
  readers: Pick<JournalSqlReaderPool, 'recycleSourceReaders' | 'releaseSourceReaders'>
  lock: typeof acquireJournalLegacyFileLock
  ownsProfile: () => boolean
  signal: AbortSignal
  observation: LegacyProofObservation & { walBytes: string }
  proven: LegacySourceHeld
  onRemoval: (removed: boolean) => Partial<LegacyJournalRetirementOutcome>
}): Promise<Partial<LegacyJournalRetirementOutcome> | null> {
  const { filename, directory, writer, readers, lock, ownsProfile, signal, observation } = input
  const recycled = await readers.recycleSourceReaders()
  if (!recycled) {
    return null
  }
  let lease: Awaited<ReturnType<typeof acquireJournalLegacyFileLock>> | undefined
  try {
    signal.throwIfAborted()
    // One full-sync commit makes every converted row durable before the original goes.
    const destination = await legacyDestinationIdentity(journalDomainDatabasePath(directory))
    signal.throwIfAborted()
    if (destination.main !== observation.store) {
      return null
    }
    const { version, layout, proof, store } = input.proven
    const retiring: LegacySourceRetiring = { version, phase: 'retiring', layout, proof, store }
    const saved = await writer.maintain({
      kind: 'legacy-retirement-save',
      value: JSON.stringify(retiring),
      durable: true,
      destination
    })
    if (saved !== true) {
      throw new Error('legacy retirement commit was not acknowledged')
    }
    signal.throwIfAborted()
    lease = await lock(filename, AbortSignal.any([recycled.signal, signal]))
    signal.throwIfAborted()
    if (
      !lease.held() ||
      !ownsProfile() ||
      !(await legacySourceUnchanged(filename, directory, observation))
    ) {
      return null
    }
    signal.throwIfAborted()
    return input.onRemoval(await lease.retire(observation.walBytes))
  } finally {
    try {
      await lease?.close()
    } finally {
      readers.releaseSourceReaders(recycled)
    }
  }
}

export async function saveHeldLegacyJournal(
  writer: Pick<JournalSqlOwner, 'maintain'>,
  proven: LegacySourceHeld
): Promise<void> {
  const saved = await writer.maintain({
    kind: 'legacy-retirement-save',
    value: JSON.stringify(proven),
    durable: false
  })
  if (saved !== true) {
    throw new Error('legacy retirement hold was not acknowledged')
  }
}
