import { JournalLegacyIneligibleError } from './journal-legacy-retention-error'
import { ownsOrcadProfileDirectory } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import {
  journalDatabasePath,
  journalDomainDatabasePath,
  journalRunningOrcaVersion
} from './database/journal-host-database'
import {
  legacyDestinationIdentity,
  legacyFilePresent,
  legacyCompanionsPresent,
  removeLeftoverLegacyCompanions as removeLeftovers
} from './journal-legacy-retirement-files'
import type { LegacySourceHeld, LegacySourceRetiring } from './journal-legacy-retirement-state'
import {
  acquireJournalLegacyFileLock,
  createJournalLegacyFileEligibility,
  legacyJournalDeleteFailure
} from './journal-legacy-file-lock'
import type { JournalSqlOwner } from './journal-sql-owner'
import {
  LegacyJournalRetirementReporter,
  LegacyJournalRetirementLaunchReport,
  legacyProofFailureOutcome,
  type LegacyJournalRetirementOutcome
} from './journal-legacy-retirement-outcome'
import { legacyJournalRetirementDeletes } from './journal-legacy-retirement-rollout'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalSqlConversions } from './journal-sql-conversions'
import { JournalLegacyProof, type LegacyProofObservation } from './journal-legacy-proof'
import * as legacy from './journal-legacy-retirement-held'

/**
 * Deletes the original journal once this store provably holds all of it, read from content: on a
 * later Orca version than the one that copied the profile, after the older-Orca reconcile absorbed
 * the original as it is now, with every chat held here (converted, or deleted here) and its
 * uploads claimed. Where a chat's record or waiting text differ on the two sides, the original's
 * version is kept here verbatim first. Tabs an older Orca opened or closed are not adopted by
 * design. Every failed check keeps the file and retries later.
 */
export class JournalLegacyRetirement {
  private readonly filename: string
  private readonly stopped = new AbortController()
  private readonly proof: JournalLegacyProof
  private diagnosed?: string
  private retryAt = 0
  private retryDelay = 60_000
  private done = false
  private readonly launchReport = new LegacyJournalRetirementLaunchReport()
  private readonly reporter: LegacyJournalRetirementReporter
  private activeMs = 0
  private readonly waits = legacy.legacyProofWaits()
  private startedAt: number | undefined
  // What the proof read this launch, so a failed attempt still reports the file's size.
  private observed: (LegacyProofObservation & { walBytes: string }) | undefined
  // The first finished walk this launch: a retry walks only from saved progress, so counts less.
  private finishedWalk: legacy.FinishedWalk | undefined
  // Removing the side files a removal cut short left, after the main file was gone.
  private leftovers = false
  /** This install's rollout cohort, read again at each attempt and right before deleting. */
  private readonly resolveDeletes: () => boolean
  private deletes: boolean
  // Done because a cohort that keeps the file finished its proof; a later admission reopens it.
  private kept = false

  constructor(
    private readonly directory: string,
    private readonly writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly readers: Pick<
      JournalSqlReaderPool,
      'legacyProof' | 'importState' | 'recycleSourceReaders' | 'releaseSourceReaders'
    >,
    conversions: Pick<JournalSqlConversions, 'ensure'>,
    boundary: () => Promise<boolean>,
    private readonly report: (error: unknown) => void,
    private readonly ownsProfile = () => ownsOrcadProfileDirectory(directory),
    private readonly lock = acquireJournalLegacyFileLock,
    rest: (started: number) => Promise<void> = async () => {},
    private readonly eligibility = createJournalLegacyFileEligibility(),
    private readonly version = journalRunningOrcaVersion(),
    deletes: boolean | (() => boolean) = legacyJournalRetirementDeletes
  ) {
    this.filename = journalDatabasePath(directory)
    this.resolveDeletes = typeof deletes === 'function' ? deletes : () => deletes
    this.deletes = this.resolveDeletes()
    this.reporter = new LegacyJournalRetirementReporter(writer, version, () => this.deletes)
    this.proof = new JournalLegacyProof(
      writer,
      readers,
      // A conversion can wait for idle inside, so active time leaves conversions out entirely.
      { ensure: this.waits.timed((id, foreground) => conversions.ensure(id, foreground)) },
      this.waits.timed(boundary),
      this.stopped.signal,
      this.waits.timed(rest)
    )
  }

  stop(): void {
    this.stopped.abort()
  }

  async run(): Promise<void> {
    const failure: Pick<LegacyJournalRetirementOutcome, 'delete_step'> = {}
    try {
      await this.attempt(failure)
    } catch (error) {
      // Unsupported storage or file identity doesn't change while this process runs.
      if (error instanceof JournalLegacyIneligibleError && !this.done) {
        this.done = true
        await this.outcome({ outcome: 'deferred', defer: 'unsupported_storage' }).catch(() => {})
      } else if (this.leftovers) {
        await this.outcome({ outcome: 'deferred', defer: 'leftover_files' }).catch(() => {})
      } else {
        const failed = legacyProofFailureOutcome(
          error,
          legacy.walkedFor(this.finishedWalk, this.observed) ?? this.proof.walked,
          this.proof.finished && this.deletes,
          this.stopped.signal.aborted
        )
        failed.sourceBytes = this.observed ? legacy.sourceBytes(this.observed) : null
        failed.activeMs = this.activeMs
        if (failed.outcome === 'delete_failed') {
          Object.assign(failed, legacyJournalDeleteFailure(failure.delete_step ?? 'helper', error))
        }
        await this.outcome(failed).catch(() => {})
      }
      this.later()
      const message = error instanceof Error ? error.message : String(error)
      if (this.diagnosed !== message) {
        this.diagnosed = message
        this.report(error)
      }
    }
  }

  private async attempt(
    failure: Pick<LegacyJournalRetirementOutcome, 'delete_step'>
  ): Promise<void> {
    if (this.done && this.kept && !this.stopped.signal.aborted && this.resolveDeletes()) {
      this.done = this.kept = false
      this.proof.forgetFinished()
    }
    if (this.done && !this.stopped.signal.aborted) {
      return this.reporter.resendUnsent()
    }
    if (this.done || this.stopped.signal.aborted || performance.now() < this.retryAt) {
      return
    }
    this.deletes = this.resolveDeletes()
    if (this.launchReport.reported) {
      return
    }
    const present = await legacyFilePresent(this.filename)
    // Main skips ownership only when the original is present and the version is unknown.
    if ((!present || this.version !== null) && !this.ownsProfile()) {
      return this.launchReport.defer('not_owner', this.deletes)
    }
    // No other Orca runs this profile while we hold its lock, so an absent original stays absent.
    if (!present) {
      const { reported, retirement } = await legacy.readRetirementState(this.writer)
      this.reporter.saved(reported)
      if (await legacyCompanionsPresent(this.filename)) {
        // Finishing a removal cut short deletes too, so a cohort that keeps the file keeps these.
        this.deletes = this.resolveDeletes()
        if (!this.deletes) {
          this.done = this.kept = true
          return this.outcome({ outcome: 'deferred', defer: 'leftover_files' })
        }
        this.leftovers = true
        let paused = false
        await removeLeftovers(this.filename, legacy.absorbedWal(retirement), () => {
          if (this.resolveDeletes()) {
            return true
          }
          paused = true
          return false
        })
        // A WAL this store never proved absorbed stays, so the file isn't fully gone.
        if (await legacyCompanionsPresent(this.filename)) {
          this.done = true
          this.kept = paused || !this.resolveDeletes()
          return this.outcome({ outcome: 'deferred', defer: 'leftover_files' })
        }
      }
      this.done = true
      return this.outcome({
        outcome: legacy.deletedBefore(retirement) ? 'deleted_before' : 'absent'
      })
    }
    if (this.version === null) {
      return this.launchReport.defer('no_version', this.deletes)
    }
    this.startedAt ??= performance.now()
    const saved = await legacy.readRetirementState(this.writer)
    this.reporter.saved(saved.reported)
    // Retirement runs on an update: the version that copied the profile, or an older one, keeps it.
    const later = legacy.laterVersion(this.version, saved.convertedBy)
    const observation = later
      ? await legacy.observeLegacySource(this.filename, this.directory, saved)
      : null
    if (!observation || this.proof.refused(saved.retirement, observation)) {
      this.done = true
      const reason = observation ? this.proof.refusalReason : undefined
      return this.outcome(
        reason
          ? {
              outcome: 'refused',
              reason,
              artifact: this.proof.refusalArtifact ?? 'unknown',
              completeness: 'partial',
              sourceBytes: observation ? legacy.sourceBytes(observation) : null
            }
          : { outcome: 'deferred', defer: later ? 'not_reconciled' : 'same_version' }
      )
    }
    this.observed = observation
    // Proven before and held: a build that keeps the file reads that instead of walking again.
    const held = legacy.heldFor(saved.retirement, observation)
    if (held && !this.deletes) {
      this.done = this.kept = true
      return this.outcome(legacy.provenOutcome('proof_complete', held, observation, null, true))
    }
    await this.eligibility.present()
    await this.eligibility.check(this.filename, this.stopped.signal)
    this.proof.observe(observation)
    this.proof.resume(saved.retirement, observation)
    const started = performance.now()
    const waited = this.waits.waitedMs()
    try {
      await this.proof.run(observation)
    } finally {
      this.activeMs += performance.now() - started - (this.waits.waitedMs() - waited)
    }
    // Every early return below waits out the backoff: no helper or full-sync commit each minute.
    failure.delete_step = 'revalidate'
    if (!(await legacy.legacySourceUnchanged(this.filename, this.directory, observation))) {
      return this.later()
    }
    const walked = legacy.walkedFor(this.finishedWalk, observation) ?? this.proof.walked
    this.finishedWalk = { proof: observation.proof, store: observation.store, walked }
    const proven: LegacySourceHeld = {
      version: 2,
      phase: 'held',
      layout: this.proof.layout,
      proof: observation.proof,
      store: observation.store,
      counts: walked.counts,
      whole: walked.whole
    }
    this.deletes = this.resolveDeletes() // a kill switch during the walk stops before any commit
    if (!this.deletes) {
      return this.hold(proven, observation, walked.resumed)
    }
    failure.delete_step = 'readers'
    const recycled = await this.readers.recycleSourceReaders()
    if (!recycled) {
      return this.later()
    }
    const signal = AbortSignal.any([recycled.signal, this.stopped.signal])
    let lease: Awaited<ReturnType<typeof acquireJournalLegacyFileLock>> | undefined
    let removal: Partial<LegacyJournalRetirementOutcome>
    try {
      failure.delete_step = 'revalidate'
      const destination = await legacyDestinationIdentity(journalDomainDatabasePath(this.directory))
      if (destination.main !== observation.store) {
        return this.later()
      }
      const retiring: LegacySourceRetiring = {
        version: 2,
        phase: 'retiring',
        layout: this.proof.layout,
        proof: observation.proof,
        store: observation.store
      }
      // One full-sync commit makes every converted row durable before the original goes.
      failure.delete_step = 'commit'
      if (
        (await this.writer.maintain({
          kind: 'legacy-retirement-save',
          value: JSON.stringify(retiring),
          durable: true,
          destination
        })) !== true
      ) {
        throw new Error('legacy retirement commit was not acknowledged')
      }
      failure.delete_step = 'lock'
      lease = await this.lock(this.filename, signal)
      // Checked again while held: from here no SQLite connection can open or write the original.
      failure.delete_step = 'revalidate'
      if (
        !lease.held() ||
        !this.ownsProfile() ||
        !(await legacy.legacySourceUnchanged(this.filename, this.directory, observation)) ||
        !this.resolveDeletes() // last: nothing awaited between it and the delete
      ) {
        return this.later()
      }
      failure.delete_step = 'helper'
      this.done = await lease.retire(observation.walBytes)
      removal = legacy.provenOutcome(
        this.done ? 'deleted' : 'delete_failed',
        proven,
        observation,
        this.activeMs,
        walked.resumed
      )
      if (!this.done) {
        this.later()
        Object.assign(removal, legacyJournalDeleteFailure('helper'))
      }
    } finally {
      try {
        await lease?.close()
      } finally {
        // Conversions wait on this gate; a failed helper must never keep it closed.
        this.readers.releaseSourceReaders(recycled)
      }
    }
    // Reported once the lock and the reader gate are released: reporting waits on the writer.
    await this.outcome(removal)
  }

  /** The proof finished and this build keeps the file: saved, so later launches don't walk again. */
  private async hold(
    proven: LegacySourceHeld,
    observation: LegacyProofObservation & { walBytes: string },
    resumed: boolean
  ): Promise<void> {
    await legacy.saveLegacyRetirementHold(this.writer, proven)
    this.done = this.kept = true
    await this.outcome(
      legacy.provenOutcome('proof_complete', proven, observation, this.activeMs, resumed)
    )
  }

  private outcome(fields: Partial<LegacyJournalRetirementOutcome>): Promise<void> {
    const elapsedMs = this.startedAt === undefined ? null : performance.now() - this.startedAt
    return this.reporter.report({ elapsedMs, ...fields })
  }

  /** Tried again after the backoff; a finished proof is never reused without its checks. */
  private later(): void {
    this.proof.forgetFinished()
    this.retryAt = performance.now() + this.retryDelay
    this.retryDelay = Math.min(this.retryDelay * 2, 60 * 60_000)
  }
}
