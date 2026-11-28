import { join } from 'node:path'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { withFileTransactionLock } from '../../../filesystem/file-transaction-lock'
import {
  normalizeState,
  settledFailureRecord,
  shouldReplaceMarker,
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
  dismissedOffer,
  recordDismissedOffers,
  readAutomaticReservationLedger,
  ledgerWithTakes,
  writeAutomaticRestartLedger
} from './agent-session-recovery-automatic-ledger'
import {
  publishRecoveryCapsuleState,
  readRecoveryCapsuleState
} from './agent-session-recovery-capsule-file'

export const AGENT_SESSION_RECOVERY_CAPSULE_FILE = 'agent-session-recovery.json'

export type RecoveryResumeSettlement = 'complete' | 'reopen' | AgentSessionResumeFailureInput

type StoredRecords = Pick<RecoveryCapsuleState, 'entries' | 'failed'>

/** Durable, per-session restart offers. Listing never spends an offer. */
export class AgentSessionRecoveryCapsule {
  private readonly filePath: string
  private readonly activeOperations = new Map<string, number>()

  constructor(stateDirectory: string) {
    this.filePath = join(stateDirectory, AGENT_SESSION_RECOVERY_CAPSULE_FILE)
  }

  /** A live in-process action keeps its reservation even if its persisted lease expires. */
  holdResume(operationId: string): () => void {
    this.activeOperations.set(operationId, (this.activeOperations.get(operationId) ?? 0) + 1)
    return () => {
      const count = this.activeOperations.get(operationId) ?? 0
      if (count <= 1) {
        this.activeOperations.delete(operationId)
      } else {
        this.activeOperations.set(operationId, count - 1)
      }
    }
  }

  list(now: number): Promise<AgentSessionResumeMarker[]> {
    return withFileTransactionLock(this.filePath, async () => {
      const { entries } = this.normalize(await this.readState(), now)
      return entries.filter((entry) => entry.state === 'pending').map((entry) => entry.marker)
    })
  }

  /** Read settled failed actions without consuming their records. */
  listFailed = (now: number): Promise<AgentSessionResumeFailureRecord[]> =>
    withFileTransactionLock(
      this.filePath,
      async () => this.normalize(await this.readState(), now).failed
    )

  /** Adds fresh teardown witnesses while preserving an action already in progress. */
  record(markers: readonly AgentSessionResumeMarker[], now: number): Promise<void> {
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
      const bySession = new Map(entries.map((entry) => [entry.marker.sessionId, entry]))
      const failedBySession = new Map(failed.map((failure) => [failure.marker.sessionId, failure]))
      const dismissedAt = state.dismissedAt
      const ledger = await readAutomaticReservationLedger(this.filePath)
      for (const marker of markers) {
        if (
          (dismissedAt !== undefined && marker.recordedAt <= dismissedAt) ||
          (ledger !== null && dismissedOffer(ledger, marker))
        ) {
          continue
        }
        const existing = bySession.get(marker.sessionId)
        if (existing?.state === 'in-progress') {
          const current = existing.replacement ?? existing.marker
          if (
            shouldReplaceMarker(current, marker) &&
            (marker.recordedAt > current.recordedAt || marker.teardownId !== current.teardownId)
          ) {
            bySession.set(marker.sessionId, { ...existing, replacement: marker })
          }
          continue
        }
        const failure = failedBySession.get(marker.sessionId)
        if (
          (existing && !shouldReplaceMarker(existing.marker, marker)) ||
          (failure && !shouldReplaceMarker(failure.marker, marker))
        ) {
          continue
        }
        // A newer witness than a recorded failure supersedes it when the records are normalized.
        bySession.set(marker.sessionId, { state: 'pending', marker })
      }
      // Keep dismissal fences across newer interruptions; older delayed writers must not resurrect offers.
      await this.publish({ entries: [...bySession.values()], failed }, now, dismissedAt)
    })
  }

  /** Reserve selected offers for one user action; failures retry only when named explicitly.
   * Preserve failure guidance until the retry settles. An automatic action reserves only what
   * the ledger allows, failures included. */
  beginResume(
    sessionIds: readonly string[] | undefined,
    operationId: string,
    now: number,
    automatic = false
  ): Promise<AgentSessionResumeMarker[]> {
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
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
      for (const { marker } of failed) {
        // A person's unnamed action leaves failures alone; Orca's own retries what the ledger allows.
        const named = requested?.has(marker.sessionId) ?? false
        const take = ledger
          ? (requested === null || named) && automaticallyContinuable(ledger, marker, now)
          : named
        if (take && !held.has(marker.sessionId)) {
          next.push(reserve(marker))
        }
      }
      if (selected.length > 0) {
        await this.publish({ entries: next, failed }, now, state.dismissedAt)
        if (ledger) {
          // Count the launch's reservations in one write. This can spend throttle slots before send.
          await writeAutomaticRestartLedger(
            this.filePath,
            ledgerWithTakes(ledger, selected, now)
          ).catch(() => console.warn('[agent-session] recording restart request rate failed'))
        }
      }
      return selected
    })
  }

  /** Reopens inactive reservations from before this host started. */
  reclaimResumes(now: number, before: number): Promise<void> {
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
      const abandoned = (entry: RecoveryEntry) =>
        entry.state === 'in-progress' &&
        !this.activeOperations.has(entry.operationId ?? '') &&
        (entry.startedAt ?? 0) < before
      if (entries.some(abandoned)) {
        const next = entries.map((entry): RecoveryEntry =>
          abandoned(entry) ? { state: 'pending', marker: entry.replacement ?? entry.marker } : entry
        )
        await this.publish({ entries: next, failed }, now, state.dismissedAt)
      }
    })
  }

  completeResume(operationId: string, sessionIds: readonly string[], now: number): Promise<void> {
    return this.settleResume(operationId, new Map(sessionIds.map((id) => [id, 'complete'])), now)
  }

  failResume(
    operationId: string,
    failures: readonly AgentSessionResumeFailureInput[],
    now: number
  ): Promise<void> {
    return this.settleResume(operationId, new Map(failures.map((row) => [row.sessionId, row])), now)
  }

  /** Update only this operation's rows; repeating a write after rename is a no-op. */
  settleResume(
    operationId: string,
    outcomes: ReadonlyMap<string, RecoveryResumeSettlement>,
    now: number
  ): Promise<void> {
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
      const failures = new Map(failed.map((row) => [row.marker.sessionId, row]))
      let changed = false
      const next = entries.flatMap((entry): RecoveryEntry[] => {
        const id = entry.marker.sessionId
        const outcome = this.owns(entry, operationId) ? outcomes.get(id) : undefined
        if (!outcome) {
          return [entry]
        }
        changed = true
        if (outcome === 'complete') {
          failures.delete(id)
        } else if (outcome !== 'reopen') {
          failures.set(id, settledFailureRecord(entry.marker, outcome, failures.get(id)))
        }
        const marker = entry.replacement ?? (outcome === 'reopen' ? entry.marker : undefined)
        return marker ? [{ state: 'pending', marker }] : []
      })
      if (changed) {
        await this.publish(
          { entries: next, failed: [...failures.values()] },
          now,
          state.dismissedAt
        )
      }
    })
  }

  /** Dismiss selected/all records; the same cut read again stays dismissed, a later cut is offered. */
  dismiss(
    sessionIds: readonly string[] | 'all',
    now: number,
    /** Evaluate preserved records under the lock against their stored markers. */
    keep: (marker: AgentSessionResumeMarker) => boolean = () => false
  ): Promise<RecoveryDismissal> {
    return withFileTransactionLock(this.filePath, async () => {
      const named = sessionIds === 'all' ? null : new Set(sessionIds)
      const state = await this.readState()
      const removal = removeOffers(
        this.normalize(state, now),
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
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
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

  rollbackResume(operationId: string, now: number): Promise<void> {
    return withFileTransactionLock(this.filePath, async () => {
      const state = await this.readState()
      const { entries, failed } = this.normalize(state, now)
      if (!entries.some((entry) => this.owns(entry, operationId))) {
        return
      }
      const next = entries.map((entry): RecoveryEntry =>
        this.owns(entry, operationId)
          ? { state: 'pending', marker: entry.replacement ?? entry.marker }
          : entry
      )
      // Normalize rollback to retain settled failures instead of recreating pending offers.
      await this.publish({ entries: next, failed }, now, state.dismissedAt)
    })
  }

  /** Preserve records unreadable to this host for a compatible Orca. */
  clearAll(now: number, keep: KeepRecord = () => false): Promise<RecoveryDismissal> {
    return withFileTransactionLock(this.filePath, async () => {
      let state: Pick<RecoveryCapsuleState, 'entries' | 'failed'>
      try {
        state = this.normalize(await this.readState(), now)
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

  private normalize = (state: StoredRecords, now: number): StoredRecords =>
    normalizeState(state, now, this.activeOperations)

  private publish(
    records: StoredRecords,
    now: number,
    dismissedAt: number | undefined
  ): Promise<void> {
    return publishRecoveryCapsuleState(this.filePath, this.normalize(records, now), dismissedAt)
  }
}
