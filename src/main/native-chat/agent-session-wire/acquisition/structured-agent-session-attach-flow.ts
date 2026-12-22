import { launchAccountFencedError } from '../providers/structured-agent-session-adapter-errors'
import { readForkMarker, withForkMarker } from '../publication/history/agent-session-fork-marker'
import * as attachFailure from './structured-agent-session-attach-failure'
import * as failedRefusal from './structured-agent-session-failed-create-refusal'
import type * as Provider from '../providers/structured-agent-session-adapter'

import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentChatPermissionChoice as Permission } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  admitAttachOrRefuse,
  attachJournal,
  classifyStoreFailure,
  reserveRequestFor,
  type AgentSessionAttachAuthority,
  type AgentSessionAttachParams,
  type AttachedJournal
} from './structured-agent-session-attach'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import {
  adapterSupportsCreateIfDeclared,
  hostCanStartRecord
} from '../providers/structured-agent-session-provider-support'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { resolveAgentSessionReplayOutcome } from '../operations/structured-agent-session-replay-outcome'
import { captureAttachedHydration } from './structured-agent-session-attach-hydration'
import { acquireOwner, unsupportedAgentSessionAttach } from './structured-agent-session-acquisition'
import {
  importAdoptedTranscript,
  prepareAdoptedTranscript
} from './structured-agent-session-adopted-import'
import {
  withAgentSessionCreatePhase,
  type AgentSessionCreatePhaseRecorder
} from '../../../observability/agent-session-instrumentation'
import type { StructuredAgentSessionStartupAttempt } from '../startup/structured-agent-session-startup-attempt-contract'
import type { StructuredAgentSessionStartupProgress } from '../startup/structured-agent-session-startup-tracking'
import type { JournalReplacementItem } from '../../agent-session-journal/context-epochs/journal-epoch-replacement'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import {
  heldStructuredAgentSessionAttachLock,
  type StructuredAgentSessionAttachLock
} from './structured-agent-session-attach-lock'

export type AttachedOwner = 'acquired' | 'kept' | 'none'

export type AttachFlowInput = {
  store: AgentSessionRecordStore
  adapter: Provider.StructuredAgentSessionAdapter
  agents: Pick<StructuredAgentRegistry, 'definition'>
  logger: StructuredAgentSessionLogger
  stateDirectory?: string
  authority: AgentSessionAttachAuthority
  callerKey: string
  telemetryCaller?: () => string | undefined
  params: AgentSessionAttachParams
  now: () => number
  recordPhase?: AgentSessionCreatePhaseRecorder
  /** Stop/close cancellation must not wait behind acquisition. */
  acquireSignal?: AbortSignal
  /** Absent means the caller already holds serialization. */
  lock?: StructuredAgentSessionAttachLock
  /** Transient catalog used to validate new-chat choices. */
  models?: Parameters<typeof reserveRequestFor>[0]['models']
  startupAttemptId?: string
  /** Mint before acquisition so spawn callbacks identify the same registered attempt. */
  onStartupAttempt?: (
    attempt: StructuredAgentSessionStartupAttempt
  ) => StructuredAgentSessionStartupProgress
  startupOptions?: Readonly<Record<string, string>>
  /** See `StructuredAgentSessionStartupAttempt.accountFence`. */
  accountFence?: AgentSessionAccountHome
  targetAccount?: Provider.StructuredAgentSessionAcquireInput['targetAccount']
  restartAccountCurrent?: Provider.RestartAccountCheck
  launchPermissionMode?: (record: AgentSessionRecord) => Promise<Permission | undefined>
  /** Publish journal before new-owner sends; distinguish newly starting, retained live and resting owners. */
  onAttached: (
    attached: AttachedJournal,
    acquisitionGeneration: string | null,
    owner: AttachedOwner,
    /** The account the spawned child launched under, as far as its adapter reports one. */
    launched: { accountHome?: AgentSessionAccountHome; accountKey?: string; accountTarget?: string }
  ) => Promise<void> | void
  /** Wait outside commits for sink drains/provider reads. */
  beforePublish?: (owner: AttachedOwner) => Promise<void>
  /** Commit outcome before indexing the child as session-owned. */
  onPublish?: (attached: AttachedJournal, recordOutcome: () => Promise<void>) => Promise<void>
  eventSink?: StructuredAgentSessionEventSink
  /** Prevent acquisition-window events from reaching superseded journals. */
  onAcquiring?: () => Promise<void> | void
  /** Refuses the spawn while a terminal may still be writing the record's conversation. */
  assertNoTerminalWriter?: (record: AgentSessionRecord) => Promise<void>
  /** Settles writes already captured by the superseded journal before opening another. */
  beforeJournalOpen?: () => Promise<void> | void
  /** Adopt the conversation’s journal; attach never owns its open. */
  openConversation: (record: AgentSessionRecord) => Promise<AgentSessionJournal>
  /** Report release failure cause and whether provider-root exit was observed. */
  onAcquisitionReleased?: (cause: unknown, verdict: { rootGone: boolean }) => void
  /** Provider words stay host-side, outside refusals. */
  startedFor?: string | undefined
  passiveRelayRebind?: boolean | undefined
  onAcquisitionFailed?: (error: unknown) => void
}

export async function performAttach(
  input: AttachFlowInput
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const { params, store } = input
  const sessionId = params.envelope.sessionId
  const admitted = admitAttachOrRefuse(params)
  if (!admitted.ok) {
    return admitted
  }
  // All starts validate agent storage identity; unsupported records remain readable.
  const supported = (record: AgentSessionRecord | null) =>
    record === null
      ? input.agents.definition(params.agent) !== null &&
        adapterSupportsCreateIfDeclared(input.adapter, params.location, params.agent)
      : hostCanStartRecord(input, record)
  // Ensure/recovery bypass create intent, so recheck before effects.
  if (!supported(store.getRecord(sessionId))) {
    return unsupportedAgentSessionAttach()
  }

  const lock = input.lock ?? heldStructuredAgentSessionAttachLock(input.acquireSignal)
  const preparedTranscript = store.getRecord(sessionId)
    ? { ok: true as const, items: null }
    : await prepareAdoptedTranscript(params, lock.signal)
  if (!preparedTranscript.ok) {
    return preparedTranscript
  }
  return finishPreparedAttach(admitted.fingerprint, preparedTranscript.items)

  async function finishPreparedAttach(
    fingerprint: string,
    preparedItems: JournalReplacementItem[] | null
  ): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
    let record: AgentSessionRecord
    let acquisitionGeneration: string | null = null
    let launched: Parameters<AttachFlowInput['onAttached']>[3] = {}
    let owner: AttachedOwner = 'kept'
    let reserved: Awaited<ReturnType<typeof store.reserveOwner>> | null = null
    let unsupportedReservationSettlementAttempted = false
    let replayed = false
    try {
      const reservation = await withAgentSessionCreatePhase(
        'reserve_owner',
        input.recordPhase,
        () =>
          lock.commit(() =>
            store.reserveOwner(
              reserveRequestFor({
                sessionId,
                params,
                authority: input.authority,
                callerKey: input.callerKey,
                fingerprint,
                now: input.now(),
                models: input.models
              })
            )
          )
      )
      record = reservation.record
      replayed = reservation.disposition === 'replayed'
      if (input.targetAccount && (replayed || reservation.disposition === 'retry-reservation')) {
        throw launchAccountFencedError()
      }
      // Recheck support after reservation; settle pending reservations invalidated by drift.
      reserved = reservation
      if (!supported(record)) {
        if (
          record.lease.claimStatus === 'reserved' &&
          record.lease.handoffStage === 'new-owner-proving' &&
          record.lease.reservedSpawnToken
        ) {
          unsupportedReservationSettlementAttempted = true
          await attachFailure.settleUnsupportedReservation(input, record)
        }
        return unsupportedAgentSessionAttach()
      }
      if (
        replayed &&
        reservation.operationRow.outcome.status !== 'pending' &&
        reservation.operationRow.outcome.status !== 'succeeded'
      ) {
        const replay = resolveAgentSessionReplayOutcome({
          operationId: params.envelope.clientOperationId,
          outcome: reservation.operationRow.outcome,
          reconstruct: () => null
        })
        if (replay.decision === 'refuse') {
          return { ok: false, refusal: replay.refusal }
        }
      }
      if (agentSessionLeaseAdmitsWriter(record.lease)) {
        // Keep the existing live owner.
      } else if (replayed && reservation.operationRow.outcome.status === 'succeeded') {
        // Successful creates replay at rest after their child ends; next send starts another.
        owner = 'none'
      } else {
        const {
          record: acquiredRecord,
          acquisitionGeneration: nextGeneration,
          ...rest
        } = await withAgentSessionCreatePhase('acquire_owner', input.recordPhase, () =>
          acquireOwner(input, record)
        )
        record = acquiredRecord
        acquisitionGeneration = nextGeneration
        launched = rest
        owner = 'acquired'
      }
    } catch (error) {
      const reservedRecord = reserved?.record ?? null
      const wording = {
        record: reservedRecord ?? store.getRecord(sessionId),
        newSession: !params.providerHandle
      }
      const spawnToken = reservedRecord?.lease.reservedSpawnToken
      if (reservedRecord && spawnToken && !unsupportedReservationSettlementAttempted) {
        const prior = reserved?.priorDeathEvidence
        try {
          await store.settleFailedAcquisition({
            sessionId,
            fence: reservedRecord.lease.runtimeFence,
            spawnToken,
            callerKey: input.callerKey,
            operationId: params.envelope.clientOperationId,
            ...failedRefusal.failedAcquisitionSettlement(error, wording),
            ...(prior ? { priorDeathEvidence: prior } : {}),
            now: input.now()
          })
        } catch (settlementError) {
          throw new AggregateError(
            [error, settlementError],
            'agent session acquisition failure settlement failed'
          )
        }
      }
      input.onAcquisitionFailed?.(error)
      const failed = failedRefusal.failedAcquisitionRefusal(error, wording)
      const thrown = failed ? error : failedRefusal.preSpawnFailureInWords(error, wording)
      attachFailure.warnFailedProviderStart(
        input.logger,
        sessionId,
        wording.record,
        error,
        Boolean(failed || thrown !== error)
      )
      return (
        failed ?? {
          ok: false,
          refusal: classifyStoreFailure(
            thrown,
            store.getRecord(sessionId)?.lease.runtimeFence ?? null,
            store.getRecord(sessionId)
          )
        }
      )
    }

    let attached: AttachedJournal
    try {
      const acquired = record
      attached = await lock.commit(async () => {
        await input.beforeJournalOpen?.()
        const journal = await attachJournal({
          record: acquired,
          openConversation: input.openConversation
        })
        await importAdoptedTranscript(params, journal, acquired, preparedItems, {
          store,
          stateDirectory: input.stateDirectory,
          logger: input.logger
        })
        await input.onAttached(journal, acquisitionGeneration, owner, launched)
        return journal
      })
      await lock.wait(input.beforePublish?.(owner) ?? Promise.resolve())
      const recordOutcome = () =>
        store.recordOperationOutcome({
          callerKey: input.callerKey,
          operationId: params.envelope.clientOperationId,
          outcome: { status: 'succeeded', sessionId }
        })
      await lock.commit(() =>
        input.onPublish ? input.onPublish(attached, recordOutcome) : recordOutcome()
      )
    } catch (error) {
      return attachFailure.settlePostAcquisitionAttachFailure(input, record, error)
    }

    const fence = record.lease.runtimeFence
    const tabId = store.getSessionTabId(sessionId)
    const { page, cursor } = await captureAttachedHydration(
      store,
      sessionId,
      attached.journal,
      fence,
      withForkMarker(undefined, () => readForkMarker(store, params.envelope.sessionId))
    )
    return {
      ok: true,
      replayed,
      fence,
      cursor,
      value: {
        sessionId,
        fence,
        page,
        unconfirmedClientMessageIds: attached.unconfirmedClientMessageIds,
        ...(tabId ? { tabId } : {})
      }
    }
  }
}
