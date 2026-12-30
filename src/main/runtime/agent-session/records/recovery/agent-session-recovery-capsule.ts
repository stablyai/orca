import { join } from 'node:path'
import type { AgentSessionResumeMarker } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  MAX_FAILURE_FIELD_LENGTH,
  normalizeState,
  splitDismissedAll,
  type AgentSessionResumeFailureInput,
  type AgentSessionResumeFailureRecord,
  type KeepRecord,
  removeOffers,
  NO_RECOVERY_DISMISSAL,
  type RecoveryDismissal,
  type RecoveryCapsuleState,
  type RecoveryEntry
} from './agent-session-recovery-capsule-entries'
import {
  automaticallyContinuable,
  passOverAutomaticOffers,
  recordDismissedOffers,
  readAutomaticReservationLedger,
  recordAutomaticContinuations,
  writeAutomaticRestartLedger
} from './agent-session-recovery-automatic-ledger'
import {
  createRecoveryCapsuleLock,
  publishRecoveryCapsuleState,
  serializeRecoveryCapsule,
  readRecoveryCapsuleState,
  writeRecoveryFileDurable
} from './agent-session-recovery-capsule-file'
import {
  prepareRecoveryRecord,
  recordConfirmedInterruptions
} from './agent-session-recovery-record'

export const AGENT_SESSION_RECOVERY_CAPSULE_FILE = 'agent-session-recovery.json'

type StoredRecords = Pick<RecoveryCapsuleState, 'entries' | 'failed'>

/** Durable, per-session restart offers. Listing never spends an offer. */
export class AgentSessionRecoveryCapsule {
  private readonly filePath: string
  private readonly withLock: <T>(apply: () => Promise<T>) => Promise<T>

  constructor(stateDirectory: string) {
    this.filePath = join(stateDirectory, AGENT_SESSION_RECOVERY_CAPSULE_FILE)
    this.withLock = createRecoveryCapsuleLock(this.filePath)
  }

  list(now: number): Promise<AgentSessionResumeMarker[]> {
    return this.withLock(async () => {
      const { entries } = normalizeState(await this.readState(), now)
      return entries.filter((entry) => entry.state === 'pending').map((entry) => entry.marker)
    })
  }

  /** Read settled failed actions without consuming their records. */
  listFailed(now: number): Promise<AgentSessionResumeFailureRecord[]> {
    return this.withLock(async () => normalizeState(await this.readState(), now).failed)
  }

  /** Whether any record names the chat: an offer, one being continued, or a failure to retry. */
  holds(sessionId: string): Promise<boolean> {
    return this.withLock(async () => {
      const { entries, failed } = await this.readState()
      return [...entries, ...failed].some(({ marker }) => marker.sessionId === sessionId)
    })
  }

  /** The chat's own records, for a caller that must tell an open offer from a filed failure. */
  recordsOf(sessionId: string, now: number): Promise<StoredRecords> {
    return this.withLock(async () => {
      const { entries, failed } = normalizeState(await this.readState(), now)
      return {
        entries: entries.filter(({ marker }) => marker.sessionId === sessionId),
        failed: failed.filter(({ marker }) => marker.sessionId === sessionId)
      }
    })
  }

  /** Adds fresh teardown witnesses while preserving an action already in progress. */
  record(markers: readonly AgentSessionResumeMarker[], now: number): Promise<void> {
    return this.withLock(() => recordConfirmedInterruptions(this.filePath, markers, now))
  }

  /** Only a fenced update probes storage. Offers stay private until quit confirms child exit. */
  canRecordForAutomaticContinuation(
    markers: readonly AgentSessionResumeMarker[],
    now: number,
    options?: { probeWriteWhile: () => boolean }
  ): Promise<boolean> {
    return this.withLock(async () => {
      const { records, dismissedAt, ledger } = await prepareRecoveryRecord(
        this.filePath,
        markers,
        now
      )
      if (!ledger) {
        return false
      }
      const pending = new Set(
        normalizeState(records, now).entries.flatMap((entry) =>
          entry.state === 'pending' ? [entry.marker] : []
        )
      )
      const serialized = serializeRecoveryCapsule(records, now, dismissedAt)
      const eligible = markers.every(
        (marker) => pending.has(marker) && automaticallyContinuable(ledger, marker, now)
      )
      if (!eligible || !options) {
        return eligible
      }
      if (!options.probeWriteWhile()) {
        return false
      }
      await writeRecoveryFileDurable(this.filePath, serialized, 'probe')
      return options.probeWriteWhile()
    }).catch(() => false)
  }

  /** Reserve selected offers for one user action; failures retry only when named explicitly.
   * Preserve failure guidance until the retry settles. An automatic action reserves only what
   * the ledger allows, and records it under the same lock. */
  beginResume(
    sessionIds: readonly string[] | undefined,
    operationId: string,
    now: number,
    automatic = false
  ): Promise<AgentSessionResumeMarker[]> {
    return this.withLock(async () => {
      const state = await this.readState()
      const { entries, failed } = normalizeState(state, now)
      const ledger = automatic ? await readAutomaticReservationLedger(this.filePath) : null
      if (automatic && !ledger) {
        return []
      }
      const requested = sessionIds === undefined ? null : new Set(sessionIds)
      const selected: AgentSessionResumeMarker[] = []
      const reserve = (marker: AgentSessionResumeMarker): RecoveryEntry => {
        selected.push(marker)
        return { state: 'in-progress', operationId, startedAt: now, marker }
      }
      const next = entries.map((entry) =>
        entry.state === 'pending' &&
        (requested === null || requested.has(entry.marker.sessionId)) &&
        (!ledger || automaticallyContinuable(ledger, entry.marker, now))
          ? reserve(entry.marker)
          : entry
      )
      const held = new Set(entries.map((entry) => entry.marker.sessionId))
      for (const failure of failed) {
        if (
          !ledger &&
          requested?.has(failure.marker.sessionId) &&
          !held.has(failure.marker.sessionId)
        ) {
          next.push(reserve(failure.marker))
        }
      }
      await this.publish({ entries: next, failed }, now, state.dismissedAt)
      if (ledger && selected.length > 0) {
        // Unrecorded, an automatic reservation is undone: a later launch must not take it again.
        await writeAutomaticRestartLedger(
          this.filePath,
          recordAutomaticContinuations(ledger, selected, now)
        ).catch(async (error: unknown) => {
          await this.publish({ entries, failed }, now, state.dismissedAt)
          throw error
        })
      }
      return selected
    })
  }

  /** Ends a launch's automatic turn: what it saw that still waits is left to a person from now on.
   *  A quit during the turn records offers after `recordedBy`; those are the next launch's. */
  passOverAutomatic(recordedBy: number, now: number): Promise<void> {
    return this.withLock(async () => {
      const { entries } = normalizeState(await this.readState(), now)
      const ledger = await readAutomaticReservationLedger(this.filePath)
      if (ledger) {
        await writeAutomaticRestartLedger(
          this.filePath,
          passOverAutomaticOffers(ledger, entries, recordedBy)
        )
      }
    })
  }

  completeResume(operationId: string, sessionIds: readonly string[], now: number): Promise<void> {
    return this.withLock(async () => {
      const selected = new Set(sessionIds)
      const state = await this.readState()
      const { entries, failed } = normalizeState(state, now)
      const completed = new Set<string>()
      const next = entries.flatMap((entry) => {
        if (!this.owns(entry, operationId) || !selected.has(entry.marker.sessionId)) {
          return [entry]
        }
        completed.add(entry.marker.sessionId)
        return entry.replacement ? [{ state: 'pending' as const, marker: entry.replacement }] : []
      })
      const kept = failed.filter(({ marker }) => !completed.has(marker.sessionId))
      await this.publish({ entries: next, failed: kept }, now, state.dismissedAt)
    })
  }

  /** Settle only this operation's reserved failures; competing reservations remain untouched. */
  failResume(
    operationId: string,
    failures: readonly AgentSessionResumeFailureInput[],
    now: number
  ): Promise<Set<string>> {
    return this.withLock(async () => {
      const bySession = new Map(failures.map((failure) => [failure.sessionId, failure]))
      const state = await this.readState()
      const { entries, failed } = normalizeState(state, now)
      const filed = new Map<string, AgentSessionResumeFailureRecord>()
      const next = entries.flatMap((entry) => {
        const failure = this.owns(entry, operationId)
          ? bySession.get(entry.marker.sessionId)
          : undefined
        if (!failure) {
          return [entry]
        }
        // A newer teardown supersedes this failure before it can be published.
        if (entry.replacement) {
          return [{ state: 'pending' as const, marker: entry.replacement }]
        }
        const { sessionId, ...record } = failure
        filed.set(sessionId, {
          ...record,
          marker: entry.marker,
          reason: sliceAtCodeUnitLimit(record.reason, MAX_FAILURE_FIELD_LENGTH),
          latestPrompt: sliceAtCodeUnitLimit(record.latestPrompt, MAX_FAILURE_FIELD_LENGTH)
        })
        return []
      })
      const kept = failed.filter(({ marker }) => !filed.has(marker.sessionId))
      await this.publish(
        { entries: next, failed: [...kept, ...filed.values()] },
        now,
        state.dismissedAt
      )
      return new Set(filed.keys())
    })
  }

  /** Dismiss selected/all records; the same cut read again stays dismissed, a later cut is offered. */
  dismiss(
    sessionIds: readonly string[] | 'all',
    now: number,
    /** Evaluate preserved records under the lock against their stored markers. */
    keep: (marker: AgentSessionResumeMarker) => boolean = () => false
  ): Promise<RecoveryDismissal> {
    return this.withLock(async () => {
      const named = sessionIds === 'all' ? null : new Set(sessionIds)
      const state = await this.readState()
      const removal = removeOffers(
        normalizeState(state, now),
        (marker) => (named?.has(marker.sessionId) ?? true) && !keep(marker)
      )
      if (removal.recorded.length > 0) {
        await recordDismissedOffers(this.filePath, removal.recorded)
        await this.publish(removal.kept, now, state.dismissedAt)
      }
      return removal.dismissal
    })
  }

  /** New user messages remove only the observed witness (and failedAt for failures), preserving concurrently newer records. */
  forgetSuperseded(
    superseded: readonly { sessionId: string; recordedAt: number; failedAt?: number }[],
    now: number
  ): Promise<void> {
    return this.withLock(async () => {
      const state = await this.readState()
      const { entries, failed } = normalizeState(state, now)
      const keptEntries = entries.filter(
        (entry) =>
          entry.state !== 'pending' ||
          !superseded.some(
            (gone) =>
              gone.failedAt === undefined &&
              gone.sessionId === entry.marker.sessionId &&
              gone.recordedAt === entry.marker.recordedAt
          )
      )
      const keptFailures = failed.filter(
        (failure) =>
          !superseded.some(
            (gone) =>
              gone.sessionId === failure.marker.sessionId && gone.failedAt === failure.failedAt
          )
      )
      if (keptEntries.length !== entries.length || keptFailures.length !== failed.length) {
        await this.publish({ entries: keptEntries, failed: keptFailures }, now, state.dismissedAt)
      }
    })
  }

  rollbackResume(operationId: string, now: number, ids?: ReadonlySet<string>): Promise<void> {
    return this.withLock(async () => {
      const state = await this.readState()
      const { entries, failed } = normalizeState(state, now)
      const next = entries.map((entry): RecoveryEntry =>
        this.owns(entry, operationId) && (!ids || ids.has(entry.marker.sessionId))
          ? { state: 'pending', marker: entry.replacement ?? entry.marker }
          : entry
      )
      // Normalize rollback to retain settled failures instead of recreating pending offers.
      await this.publish({ entries: next, failed }, now, state.dismissedAt)
    })
  }

  /** Preserve records unreadable to this host for a compatible Orca. */
  clearAll(now: number, keep: KeepRecord = () => false): Promise<RecoveryDismissal> {
    return this.withLock(async () => {
      let state: Pick<RecoveryCapsuleState, 'entries' | 'failed'>
      try {
        state = normalizeState(await this.readState(), now)
      } catch {
        // Explicit dismiss may replace unreadable advisory data; fence it against late teardown resurrection.
        await this.publish({ entries: [], failed: [] }, now, now)
        return NO_RECOVERY_DISMISSAL
      }
      const { kept, dismissal } = splitDismissedAll(state, keep)
      // Fence every dismissed record; in-flight completion/rollback then cannot resurrect it.
      await this.publish(kept, now, now)
      return dismissal
    })
  }

  private owns(entry: RecoveryEntry, operationId: string): boolean {
    return entry.state === 'in-progress' && entry.operationId === operationId
  }

  private readState(): Promise<RecoveryCapsuleState> {
    return readRecoveryCapsuleState(this.filePath)
  }

  private publish(
    records: StoredRecords,
    now: number,
    dismissedAt: number | undefined
  ): Promise<void> {
    return publishRecoveryCapsuleState(this.filePath, records, now, dismissedAt)
  }
}
