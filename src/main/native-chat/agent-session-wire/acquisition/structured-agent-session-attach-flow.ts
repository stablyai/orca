import { readForkMarker, withForkMarker } from '../publication/history/agent-session-fork-marker'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  settlePostAcquisitionAttachFailure,
  settleUnsupportedReservation
} from './structured-agent-session-attach-failure'
import {
  failedAcquisitionRefusal,
  failedAcquisitionSettlement,
  preSpawnFailureInWords
} from './structured-agent-session-failed-create-refusal'

import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  admitAttachOrRefuse,
  attachJournal,
  classifyStoreFailure,
  reserveRequestFor,
  type AttachedJournal
} from './structured-agent-session-attach'
import {
  adapterSupportsCreateIfDeclared,
  hostCanStartRecord
} from '../providers/structured-agent-session-provider-support'
import { resolveAgentSessionReplayOutcome } from '../operations/structured-agent-session-replay-outcome'
import { captureAttachedHydration } from './structured-agent-session-attach-hydration'
import { acquireOwner } from './structured-agent-session-acquisition'
import {
  closeAdoptedTranscript,
  importAdoptedTranscript,
  prepareAdoptedTranscript,
  type PreparedAdoptedTranscript
} from './structured-agent-session-adopted-import'
import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import { heldStructuredAgentSessionAttachLock } from './structured-agent-session-attach-lock'
import type { AttachedOwner, AttachFlowInput } from './structured-agent-session-attach-context'

export type { AttachedOwner, AttachFlowInput } from './structured-agent-session-attach-context'

export async function performAttach(
  input: AttachFlowInput
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const { params, store } = input
  const unsupported = (): AgentSessionMutationResult<AgentSessionAttachResult> => ({
    ok: false,
    refusal: refuse(
      'structured_agent_session_unsupported',
      { reason: 'hostUnsupported' },
      'This execution host cannot create the requested structured agent session.'
    )
  })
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
    return unsupported()
  }

  const lock = input.lock ?? heldStructuredAgentSessionAttachLock(input.acquireSignal)
  const preparation = {
    snapshotStorage: input.snapshotStorage,
    launchEnv: input.authority.launchEnv,
    resolveClaudeLaunchEnvironment: input.resolveClaudeLaunchEnvironment,
    signal: lock.signal
  }
  const preparedTranscript = store.getRecord(sessionId)
    ? { ok: true as const, items: null }
    : await prepareAdoptedTranscript(params, preparation)
  if (!preparedTranscript.ok) {
    return preparedTranscript
  }
  try {
    return await finishPreparedAttach(admitted.fingerprint, preparedTranscript.items)
  } finally {
    await closeAdoptedTranscript(preparedTranscript.items)
  }

  async function finishPreparedAttach(
    fingerprint: string,
    preparedItems: PreparedAdoptedTranscript
  ): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
    let record: AgentSessionRecord
    let acquisitionGeneration: string | null = null
    let launched: { accountHome?: AgentSessionAccountHome; accountKey?: string } = {}
    let owner: AttachedOwner = 'kept'
    let reservedRecord: AgentSessionRecord | null = null
    let unsupportedReservationSettlementAttempted = false
    let replayed = false
    try {
      const reserved = await withAgentSessionCreatePhase('reserve_owner', input.recordPhase, () =>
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
      record = reserved.record
      replayed = reserved.disposition === 'replayed'
      // Recheck support after reservation; settle pending reservations invalidated by drift.
      reservedRecord = record
      if (!supported(record)) {
        if (
          record.lease.claimStatus === 'reserved' &&
          record.lease.handoffStage === 'new-owner-proving' &&
          record.lease.reservedSpawnToken
        ) {
          unsupportedReservationSettlementAttempted = true
          await settleUnsupportedReservation(input, record)
        }
        return unsupported()
      }
      if (
        replayed &&
        reserved.operationRow.outcome.status !== 'pending' &&
        reserved.operationRow.outcome.status !== 'succeeded'
      ) {
        const replay = resolveAgentSessionReplayOutcome({
          operationId: params.envelope.clientOperationId,
          outcome: reserved.operationRow.outcome,
          reconstruct: () => null
        })
        if (replay.decision === 'refuse') {
          return { ok: false, refusal: replay.refusal }
        }
      }
      if (agentSessionLeaseAdmitsWriter(record.lease)) {
        // Keep the existing live owner.
      } else if (replayed && reserved.operationRow.outcome.status === 'succeeded') {
        // Successful creates replay at rest after their child ends; next send starts another.
        owner = 'none'
      } else {
        const acquired = await withAgentSessionCreatePhase('acquire_owner', input.recordPhase, () =>
          acquireOwner(input, record)
        )
        record = acquired.record
        acquisitionGeneration = acquired.acquisitionGeneration
        launched = {
          ...(acquired.accountHome ? { accountHome: acquired.accountHome } : {}),
          ...(acquired.accountKey !== undefined ? { accountKey: acquired.accountKey } : {})
        }
        owner = 'acquired'
      }
    } catch (error) {
      const wording = {
        record: reservedRecord ?? store.getRecord(sessionId),
        newSession: !params.providerHandle
      }
      const spawnToken = reservedRecord?.lease.reservedSpawnToken
      if (reservedRecord && spawnToken && !unsupportedReservationSettlementAttempted) {
        try {
          await store.settleFailedAcquisition({
            sessionId,
            fence: reservedRecord.lease.runtimeFence,
            spawnToken,
            callerKey: input.callerKey,
            operationId: params.envelope.clientOperationId,
            ...failedAcquisitionSettlement(error, wording),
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
      const failed = failedAcquisitionRefusal(error, wording)
      const thrown = failed ? error : preSpawnFailureInWords(error, wording)
      if (failed || thrown !== error) {
        input.logger.warn('starting the provider failed', {
          scope: 'provider-start',
          sessionId,
          error
        })
      }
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
          preparation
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
      return settlePostAcquisitionAttachFailure(input, record, error)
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
