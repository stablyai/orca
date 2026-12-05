import { JournalLegacyIneligibleError } from './journal-legacy-retention-error'
import type { AgentSessionResumeTrigger } from '../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { JournalRetirementProfile } from './journal-retirement-profile'
import { journalDatabasePath, journalRunningOrcaVersion } from './database/journal-host-database'
import { legacyFilePresent } from './journal-legacy-retirement-files'
import {
  absentLegacyJournalOutcome,
  removeProvenLegacyJournal,
  saveHeldLegacyJournal
} from './journal-legacy-retirement-removal'
import {
  acquireJournalLegacyFileLock,
  createJournalLegacyFileEligibility
} from './journal-legacy-file-lock'
import { JournalIndeterminateWriteError, type JournalSqlOwner } from './journal-sql-owner'
import {
  assertJournalRetirementPermit,
  JournalRetirementCancelledError,
  JournalRetirementRecordsPendingError
} from './journal-retirement-permit'
import {
  LegacyJournalRetirementReporter,
  LegacyJournalRetirementLaunchReport,
  type LegacyJournalRetirementOutcome
} from './journal-legacy-retirement-outcome'
import { LEGACY_JOURNAL_RETIREMENT_DELETES } from './journal-legacy-retirement-deletion'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalSqlConversions } from './journal-sql-conversions'
import { JournalLegacyProof, type LegacyProofObservation } from './journal-legacy-proof'
import {
  observeLegacySource,
  heldFor,
  heldLegacyProof,
  laterVersion,
  legacySourceUnchanged,
  walkedFor,
  type FinishedWalk,
  legacyProofWaits,
  retirementFailureOutcome,
  provenOutcome,
  readRetirementState,
  unprovenLegacyJournalOutcome
} from './journal-legacy-retirement-held'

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
  private readonly profile: JournalRetirementProfile
  private readonly writer: Pick<JournalSqlOwner, 'maintain'>
  private readonly proof: JournalLegacyProof
  private diagnosed?: string
  private retryAt = 0
  private retryDelay = 60_000
  private done = false
  private readonly launchReport = new LegacyJournalRetirementLaunchReport()
  private readonly reporter: LegacyJournalRetirementReporter
  private readonly waits = legacyProofWaits()
  private startedAt: number | undefined
  // What the proof read this launch, so a failed attempt still reports the file's size.
  private observed: (LegacyProofObservation & { walBytes: string }) | undefined
  // The first finished walk this launch: a retry walks only from saved progress, so counts less.
  private finishedWalk: FinishedWalk | undefined
  // Removing the side files a removal cut short left, after the main file was gone.
  private leftovers = false

  constructor(
    private readonly directory: string,
    writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly readers: Pick<
      JournalSqlReaderPool,
      'legacyProof' | 'importState' | 'recycleSourceReaders' | 'releaseSourceReaders'
    >,
    conversions: Pick<JournalSqlConversions, 'ensure'>,
    boundary: (signal: AbortSignal) => Promise<boolean>,
    private readonly report: (error: unknown) => void,
    ownsProfile?: () => boolean,
    private readonly lock = acquireJournalLegacyFileLock,
    rest: (started: number, signal: AbortSignal) => Promise<void> = async () => {},
    private readonly eligibility = createJournalLegacyFileEligibility(),
    private readonly version = journalRunningOrcaVersion(),
    private readonly deletes = LEGACY_JOURNAL_RETIREMENT_DELETES
  ) {
    this.profile = new JournalRetirementProfile(directory, ownsProfile)
    const { permit, signal } = this.profile
    const canDeliver = () => Atomics.load(permit, 0) === 1
    this.writer = {
      maintain: async (operation) => {
        assertJournalRetirementPermit(permit)
        return writer.maintain(operation, permit)
      }
    }
    this.filename = journalDatabasePath(directory)
    this.reporter = new LegacyJournalRetirementReporter(this.writer, version, deletes, canDeliver)
    this.proof = new JournalLegacyProof(
      this.writer,
      readers,
      // A conversion can wait for idle inside, so active time leaves conversions out entirely.
      {
        ensure: this.waits.timed((id, foreground) =>
          conversions.ensure(id, foreground, this.profile)
        )
      },
      this.waits.timed(() => boundary(signal)),
      signal,
      this.waits.timed((started) => rest(started, signal))
    )
    signal.addEventListener('abort', () => this.reporter.stop(), { once: true })
  }

  stop(trigger?: AgentSessionResumeTrigger): void {
    this.profile.stop(trigger)
  }

  async run(): Promise<void> {
    const { signal, binding } = this.profile
    if (signal.aborted) {
      return
    }
    try {
      if (binding) {
        await waitForPromiseWithSignal(binding, signal)
        signal.throwIfAborted()
      }
      if (this.done) {
        // Rides the maintenance tick: a report the usage client refused goes once it would take it.
        return await this.reporter.resendUnsent()
      }
      if (performance.now() < this.retryAt || this.launchReport.reported) {
        return
      }
      const present = await legacyFilePresent(this.filename).catch(async (error: unknown) => {
        await this.failed(error, this.profile.admit())
      })
      if (present !== undefined) {
        signal.throwIfAborted()
        await this.attempt(present)
      }
    } catch (error) {
      await this.failed(error)
    } finally {
      this.profile.finishAttempt()
    }
  }

  private async failed(error: unknown, deliver = true): Promise<void> {
    if (this.profile.signal.aborted) {
      if (error instanceof JournalIndeterminateWriteError) {
        this.diagnose(error)
      } else if (this.profile.interrupted && !this.done) {
        const interrupted = this.failureOutcome(error, true)
        if (interrupted.error === 'interrupted') {
          this.reporter.reportInterrupted(interrupted, this.profile.admitInterrupted)
        }
      }
      return
    }
    if (error instanceof JournalRetirementCancelledError) {
      if (error instanceof JournalRetirementRecordsPendingError) {
        this.later()
      }
      return
    }
    const ineligible = error instanceof JournalLegacyIneligibleError && !this.done
    this.done ||= ineligible
    const outcome: Partial<LegacyJournalRetirementOutcome> = ineligible
      ? { outcome: 'deferred', defer: 'unsupported_storage' }
      : this.leftovers
        ? { outcome: 'deferred', defer: 'leftover_files' }
        : this.failureOutcome(error)
    await this.outcome(outcome, deliver).catch(() => {})
    this.later()
    this.diagnose(error)
  }

  private failureOutcome(
    error: unknown,
    stopping = false
  ): Partial<LegacyJournalRetirementOutcome> {
    return retirementFailureOutcome(error, stopping, {
      proof: this.proof,
      deletes: this.deletes,
      observation: this.observed,
      finishedWalk: this.finishedWalk,
      activeMs: this.waits.activeMs(),
      startedAt: this.startedAt
    })
  }

  private diagnose(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (this.diagnosed !== message) {
      this.diagnosed = message
      this.report(error)
    }
  }

  private async attempt(present: boolean): Promise<void> {
    const { signal } = this.profile
    // Main skips ownership only when the original is present and the version is unknown.
    if ((!present || this.version !== null) && !this.profile.admit()) {
      signal.throwIfAborted()
      return this.launchReport.defer('not_owner', this.deletes, signal)
    }
    // No other Orca runs this profile while we hold its lock, so an absent original stays absent.
    if (!present) {
      const fields = await absentLegacyJournalOutcome(
        this.filename,
        this.writer,
        this.reporter,
        this.deletes,
        signal,
        () => {
          this.leftovers = true
        }
      )
      this.done = true
      return this.outcome(fields)
    }
    if (this.version === null) {
      return this.launchReport.defer('no_version', this.deletes, signal)
    }
    this.startedAt ??= performance.now()
    const saved = await readRetirementState(this.writer)
    signal.throwIfAborted()
    this.reporter.saved(saved.reported)
    // Retirement runs on an update: the version that copied the profile, or an older one, keeps it.
    const later = laterVersion(this.version, saved.convertedBy)
    const observation = later
      ? await observeLegacySource(this.filename, this.directory, saved)
      : null
    signal.throwIfAborted()
    if (!observation || this.proof.refused(saved.retirement, observation)) {
      this.done = true
      return this.outcome(unprovenLegacyJournalOutcome(this.proof, observation, later))
    }
    this.observed = observation
    // Proven before and held: a build that keeps the file reads that instead of walking again.
    const held = heldFor(saved.retirement, observation)
    if (held && !this.deletes) {
      this.done = true
      return this.outcome(provenOutcome('proof_complete', held, observation, null, true))
    }
    this.profile.startProof()
    await this.eligibility.present()
    signal.throwIfAborted()
    await this.eligibility.check(this.filename, signal)
    signal.throwIfAborted()
    this.proof.observe(observation)
    this.proof.resume(saved.retirement, observation)
    await this.waits.measure(() => this.proof.run(observation))
    signal.throwIfAborted()
    // Every early return below waits out the backoff: no helper or full-sync commit each minute.
    const unchanged = await legacySourceUnchanged(this.filename, this.directory, observation)
    signal.throwIfAborted()
    if (!unchanged) {
      return this.later()
    }
    const walked = walkedFor(this.finishedWalk, observation) ?? this.proof.walked
    this.finishedWalk = { proof: observation.proof, store: observation.store, walked }
    const proven = heldLegacyProof(this.proof, this.finishedWalk)
    if (!this.deletes) {
      await saveHeldLegacyJournal(this.writer, proven)
      this.done = true
      return this.outcome(
        provenOutcome('proof_complete', proven, observation, this.waits.activeMs(), walked.resumed)
      )
    }
    const removal = await removeProvenLegacyJournal({
      filename: this.filename,
      directory: this.directory,
      writer: this.writer,
      readers: this.readers,
      lock: this.lock,
      ownsProfile: () => this.profile.admit(),
      signal,
      observation,
      proven,
      onRemoval: (removed) => {
        this.done = removed
        if (!removed) {
          this.later()
        }
        return provenOutcome(
          removed ? 'deleted' : 'delete_failed',
          proven,
          observation,
          this.waits.activeMs(),
          walked.resumed
        )
      }
    })
    if (!removal) {
      return this.later()
    }
    await this.outcome(removal)
  }

  private outcome(fields: Partial<LegacyJournalRetirementOutcome>, deliver = true): Promise<void> {
    this.profile.signal.throwIfAborted()
    this.profile.finishAttempt()
    const elapsedMs = this.startedAt === undefined ? null : performance.now() - this.startedAt
    return this.reporter.report({ elapsedMs, ...fields }, deliver)
  }

  /** Tried again after the backoff; a finished proof is never reused without its checks. */
  private later(): void {
    this.proof.forgetFinished()
    this.retryAt = performance.now() + this.retryDelay
    this.retryDelay = Math.min(this.retryDelay * 2, 60 * 60_000)
  }
}
