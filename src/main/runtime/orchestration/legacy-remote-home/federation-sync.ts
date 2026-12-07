import { syncRemoteKnowledgeCalls } from '../../../knowledge/knowledge-remote-home-sync'
import { federationRelayPrefix } from '../federation/relay/federation-relay-prefix'
import { federationRelayWireItem } from '../legacy-remote/federation-relay-wire'
import type { FederationRuntime } from '../federation/federation-runtime'
import type { FederatedLifecycleSettlement } from '../legacy-remote/federation-lifecycle-settlement'
import '../../../../shared/remote-runtime/protocol/protocol-version'
import { ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../orchestration-error'
import {
  acquireFederationAckLease,
  getFederationAckedThrough,
  recordFederationAckCheckpoint
} from './federation-ack-checkpoints'
import { bindCoordinatorMutationPayload } from '../workers/reports/dispatch-message-binding'
import {
  armHomeAutoReleaseForOlderHost,
  resolveFederatedLifecycleSettlementCapability
} from './federation-sync-capability'
import { getOrchestrationPeerCapabilityCache } from '../federation/orchestration-peer-capability-cache'
import {
  parseFederatedLifecycle,
  parseRelayedMessage,
  PulledRelayPage
} from './federation-sync-message'

const FEDERATION_PULL_PAGE_SIZE = 50
const MAX_FEDERATION_PULL_PAGES_PER_SYNC = 6

/** imported and sent count new relay items, so a sync that moved nothing reads as idle. */
export type FederatedSyncResult = { imported: number; sent: number; acknowledgedThrough: number }

export function federatedSyncMovedMail(result: FederatedSyncResult): boolean {
  return result.imported > 0 || result.sent > 0
}

export async function syncFederatedDispatch(
  runtime: FederationRuntime,
  dispatchId: string,
  isCurrent: () => boolean = () => true
): Promise<FederatedSyncResult> {
  return syncFederatedDispatchPages(
    runtime,
    dispatchId,
    MAX_FEDERATION_PULL_PAGES_PER_SYNC,
    isCurrent
  )
}

async function syncFederatedDispatchPages(
  runtime: FederationRuntime,
  dispatchId: string,
  remainingPages: number,
  isCurrent: () => boolean
): Promise<FederatedSyncResult> {
  if (!isCurrent()) {
    return { imported: 0, sent: 0, acknowledgedThrough: 0 }
  }
  const db = runtime.getOrchestrationDb()
  const federated = db.getFederatedDispatch(dispatchId)
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!federated || !dispatch) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Federated Dispatch ${dispatchId} was not found.`
    )
  }
  const currentServer = await runtime.resolveOrchestrationWorkerServer(federated.environment_id)
  if (currentServer.peerFingerprint !== federated.peer_fingerprint) {
    throw new OrchestrationError(
      'peer_changed',
      `Saved environment ${federated.environment_name} now identifies a different Orca server.`
    )
  }
  const ackLease = acquireFederationAckLease(runtime, dispatchId)
  const capability = await resolveFederatedLifecycleSettlementCapability(
    runtime,
    federated,
    currentServer.pairingRevision
  )
  if (!isCurrent()) {
    return { imported: 0, sent: 0, acknowledgedThrough: federated.to_home_imported_sequence }
  }
  const supportsLifecycleSettlement =
    federated.protocol_version >= ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION &&
    capability?.supported === true
  const shouldReplayUnacknowledged =
    supportsLifecycleSettlement ||
    (federated.protocol_version >= ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION &&
      (federated.to_home_acknowledged_sequence ?? 0) < federated.to_home_imported_sequence)

  const pulledResponse = await runtime.callOrchestrationWorkerServer(
    federated.environment_id,
    'orchestration.federationPull',
    {
      dispatchId,
      afterSequence: federated.to_home_imported_sequence,
      ...(shouldReplayUnacknowledged ? { replayUnacknowledged: true } : {}),
      limit: FEDERATION_PULL_PAGE_SIZE
    },
    15_000,
    undefined,
    { expectedEnvironmentPairingRevision: currentServer.pairingRevision }
  )
  const parsedPull = PulledRelayPage.safeParse(pulledResponse)
  if (!parsedPull.success) {
    throw new OrchestrationError(
      'invalid_runtime_response',
      `The execution host returned an invalid federation relay page for ${dispatchId}.`
    )
  }
  const pulled = parsedPull.data
  if (!isCurrent()) {
    return { imported: 0, sent: 0, acknowledgedThrough: federated.to_home_imported_sequence }
  }
  let cursor =
    shouldReplayUnacknowledged && pulled.items.length > 0
      ? pulled.items[0].sequence - 1
      : federated.to_home_imported_sequence
  let imported = 0
  const settlements: { sequence: number; lifecycle: FederatedLifecycleSettlement }[] = []
  let lifecycleAcknowledgmentBarrier: number | undefined
  for (const item of pulled.items) {
    if (item.dispatch_id !== dispatchId || item.sequence !== cursor + 1) {
      throw new OrchestrationError(
        'operation_unknown',
        `Federated relay for ${dispatchId} is not contiguous after sequence ${cursor}.`
      )
    }
    const message = parseRelayedMessage(item.payload)
    const stored = db.importFederatedRelayItem({
      dispatchId,
      sequence: item.sequence,
      message: {
        id: item.message_id,
        runId: dispatch.run_id,
        // isFederatedRelaySender depends on this exact shape: this from and no sender pane key.
        from: `dispatch:${dispatchId}`,
        to: `run:${dispatch.run_id}`,
        subject: message.subject,
        body: message.body,
        type: message.type,
        priority: message.priority,
        threadId: message.threadId ?? undefined,
        replyTo: message.replyTo,
        payload: bindCoordinatorMutationPayload(message.type, message.payload, dispatchId)
      },
      lifecycle: parseFederatedLifecycle(message, item.message_id, dispatchId, dispatch.task_id)
    })
    if (
      stored.lifecycle &&
      supportsLifecycleSettlement &&
      capability?.runtimeEpoch === pulled.runtimeEpoch
    ) {
      settlements.push({
        sequence: item.sequence,
        lifecycle:
          stored.lifecycle.action === 'settled'
            ? {
                action: stored.lifecycle.outcome === 'succeeded' ? 'completed' : 'failed',
                authority: 'run_home'
              }
            : { ...stored.lifecycle, authority: 'run_home' }
      })
    }
    if (
      lifecycleAcknowledgmentBarrier === undefined &&
      federated.protocol_version >=
        ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION &&
      item.kind === 'worker_done' &&
      !(supportsLifecycleSettlement && capability?.runtimeEpoch === pulled.runtimeEpoch)
    ) {
      lifecycleAcknowledgmentBarrier = item.sequence
    }
    cursor = item.sequence
    if (stored.message.read === 0) {
      runtime.notifyMessageArrived(stored.message.to_handle, stored.message.type)
    }
    imported += stored.duplicate ? 0 : 1
  }

  await syncRemoteKnowledgeCalls(runtime, currentServer, pulledResponse, isCurrent)
  const ackIdentity = {
    environmentId: federated.environment_id,
    peerFingerprint: federated.peer_fingerprint,
    remoteRuntimeEpoch: pulled.runtimeEpoch
  }
  const durableAcknowledgedThrough =
    federated.remote_runtime_epoch === pulled.runtimeEpoch
      ? (federated.to_home_acknowledged_sequence ?? 0)
      : 0
  const acknowledgmentCursor = lifecycleAcknowledgmentBarrier
    ? lifecycleAcknowledgmentBarrier - 1
    : cursor
  if (
    isCurrent() &&
    acknowledgmentCursor >
      Math.max(getFederationAckedThrough(ackLease, ackIdentity), durableAcknowledgedThrough)
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unchanged ack receipt cast; the gate flags it only because this diff adds the autoRelease opt-in inside its span.
    const delivered = (await runtime.callOrchestrationWorkerServer(
      federated.environment_id,
      'orchestration.federationAck',
      {
        dispatchId,
        throughSequence: acknowledgmentCursor,
        ...(settlements.length > 0
          ? {
              settlements,
              ...(db.workerAutoReleaseEnabled?.() !== false ? { autoRelease: true } : {})
            }
          : {})
      },
      15_000,
      { orchestrationRequestId: `relay_ack_${dispatchId}_${cursor}` },
      { expectedEnvironmentPairingRevision: currentServer.pairingRevision }
    )) as { acknowledgedThrough: number }
    const keepRelayEligible =
      pulled.items.length === FEDERATION_PULL_PAGE_SIZE && remainingPages === 1
    const locallyAcknowledgedThrough = keepRelayEligible
      ? Math.max(0, delivered.acknowledgedThrough - 1)
      : delivered.acknowledgedThrough
    if (isCurrent()) {
      db.recordFederatedHomeAcknowledgment({
        dispatchId,
        remoteRuntimeEpoch: pulled.runtimeEpoch,
        sequence: locallyAcknowledgedThrough
      })
      recordFederationAckCheckpoint(runtime, ackLease, {
        ...ackIdentity,
        throughSequence: locallyAcknowledgedThrough
      })
    }
  }
  if (isCurrent()) {
    getOrchestrationPeerCapabilityCache(runtime).observeEpoch(
      federated.peer_fingerprint,
      pulled.runtimeEpoch
    )
    db.updateFederatedDispatchRuntimeEpoch(dispatchId, pulled.runtimeEpoch)
    // Best effort: without a deadline the worker keeps manual release, as before.
    await armHomeAutoReleaseForOlderHost(
      runtime,
      dispatchId,
      currentServer.pairingRevision,
      isCurrent
    ).catch(() => undefined)
  }
  const toWorker =
    db.getWorkerDispatch(dispatchId)?.state === 'ready'
      ? db.listPendingFederationRelay(dispatchId, 'to_worker')
      : []
  let outgoing = toWorker.map(federationRelayWireItem)
  let sent = 0
  while (outgoing.length > 0 && isCurrent()) {
    let sentThrough = outgoing.at(-1)!.sequence
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federationImport returns this receipt; the acknowledgment is validated below.
    const delivered = (await runtime.callOrchestrationWorkerServer(
      federated.environment_id,
      'orchestration.federationImport',
      { dispatchId, items: outgoing },
      15_000,
      { orchestrationRequestId: `relay_import_${dispatchId}_${sentThrough}` },
      {
        expectedEnvironmentPairingRevision: currentServer.pairingRevision,
        prepareRequest: federationRelayPrefix(dispatchId, outgoing, (last) => {
          sentThrough = last
        })
      }
    )) as { acknowledgedThrough: number }
    if (!isCurrent()) {
      break
    }
    if (!Number.isInteger(delivered.acknowledgedThrough)) {
      throw new OrchestrationError(
        'request_mismatch',
        'The federation acknowledgment has an invalid sequence.'
      )
    }
    if (delivered.acknowledgedThrough < outgoing[0]!.sequence) {
      break
    }
    db.acknowledgeFederationRelay({
      dispatchId,
      direction: 'to_worker',
      throughSequence: delivered.acknowledgedThrough
    })
    const remaining = outgoing.filter((item) => item.sequence > delivered.acknowledgedThrough)
    sent += outgoing.length - remaining.length
    outgoing = remaining
  }
  if (
    isCurrent() &&
    pulled.items.length === FEDERATION_PULL_PAGE_SIZE &&
    remainingPages > 1 &&
    lifecycleAcknowledgmentBarrier === undefined
  ) {
    const next = await syncFederatedDispatchPages(
      runtime,
      dispatchId,
      remainingPages - 1,
      isCurrent
    )
    return {
      imported: imported + next.imported,
      sent: sent + next.sent,
      acknowledgedThrough: next.acknowledgedThrough
    }
  }
  return { imported, sent, acknowledgedThrough: cursor }
}
