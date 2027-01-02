import { OrchestrationError } from '../orchestration-error'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import {
  defineLocalOnlyOrchestrationMethod,
  defineOrchestrationMethod
} from '../../rpc/methods/orchestration/access/orchestration-method-access'
import { isUserKeptWorkerTerminalOwner } from '../db/worker-terminal/worker-terminal-user-keep'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { readExactWorkerOutput } from '../../rpc/methods/orchestration/worker/output/worker-output'
import { exposeWorkerRetainReceipt } from '../../rpc/methods/orchestration/worker/release/worker-terminal-resource-presentation'
import { withStoppedHelpers } from '../../rpc/methods/orchestration/worker/worker-stop'
import { stopRemoteAttachment } from './federated-worker-stop-host'
import {
  inspectRemoteAttachment,
  observeRemoteAttachmentLiveness,
  requireHomeAttachment
} from './federation-attachment-observation'
import { releaseRemoteAttachment } from './federated-worker-release-host'
import { readRemoteAttachmentArchive } from './remote-attachment-archive-read'
import {
  readArchivedWorkerOutput,
  readSettledMissingWorkerOutput
} from '../../rpc/methods/orchestration/worker/output/worker-archive-read'
import { assertArchiveSessionsNotDeleted } from '../../rpc/methods/orchestration/worker/output/worker-archive-deletion'
import { orchestrationReader } from '../db/reader-worker/orchestration-reader-client'
import {
  SETTLED_DISPATCH_CONTEXT_STATUSES,
  WORKER_SETTLED_STATE_SET
} from '../terminal-authority/release/worker-terminal-ownership'
import { isWorkerOutputReference } from '../workers/archives/worker-output-archive'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { inspectWorkerTerminal } from '../../rpc/methods/orchestration/worker/observation/worker-observation'
import { readWorkerModelWaitStall } from '../workers/turn-stops/worker-model-wait-stalls'
import {
  FederationArchiveReadParams,
  FederationDispatchParams,
  FederationFleetSnapshotParams,
  FederationOutputReadParams,
  FederationReadParams,
  FederationReleaseParams
} from '#shared/rpc-contract/orchestration/orchestration-federation-control-params'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

type FleetObservation =
  RpcResultByMethod['orchestration.federationFleetSnapshot']['items'][number]['observation']
type FleetAdds<Field extends keyof FleetObservation> = AddedReplyField<FleetObservation, Field>
type ShowObservation = RpcResultByMethod['orchestration.federationShow']['observation']
type ShowAdds<Field extends keyof ShowObservation> = AddedReplyField<ShowObservation, Field>

function archiveUnavailableError(dispatchId: string, active: boolean): OrchestrationError {
  return new OrchestrationError(
    'archive_unavailable',
    active
      ? `Dispatch ${dispatchId} is still active and has no preserved output archive.`
      : `Dispatch ${dispatchId} was released without a preserved output archive.`
  )
}

export const ORCHESTRATION_FEDERATION_CONTROL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.federationFleetSnapshot',
    access: { kind: 'localOnly', targets: { dispatchIds: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationFleetSnapshotParams,
    handler: async (
      params,
      { runtime, authenticatedCallerFingerprint }
    ): Promise<RpcResultByMethod['orchestration.federationFleetSnapshot']> => {
      const items = await mapWithConcurrency(params.dispatchIds, 16, async (dispatchId) => {
        const attachment = runtime.parts.orchestration
          .getOrchestrationDb()
          .remoteAttachments.getRemoteDispatchAttachment(dispatchId)
        // A Dispatch this home no longer holds here, such as one from an earlier pairing, must not hide the rest.
        if (!attachment || attachment.home_peer_fingerprint !== authenticatedCallerFingerprint) {
          return {
            dispatchId,
            observation: { status: 'unverifiable' as const, exactWorker: false }
          }
        }
        const observation = await observeRemoteAttachmentLiveness(runtime, dispatchId)
        const db = runtime.parts.orchestration.getOrchestrationDb()
        const autoReleaseAt = db.terminalAutoRelease.getLiveWorkerTerminalAutoReleaseAt(dispatchId)
        const modelWait =
          params.includeModelWait && observation.status === 'live' && observation.exact
            ? readWorkerModelWaitStall(dispatchId)
            : undefined
        return {
          dispatchId,
          observation: {
            status:
              observation.status === 'live' || observation.status === 'exited'
                ? observation.status
                : ('unverifiable' as const),
            exactWorker: observation.exact,
            ...(observation.reason
              ? ({ reason: observation.reason } satisfies FleetAdds<'reason'>)
              : {}),
            ...(db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.stage === 'released'
              ? ({ released: true } satisfies FleetAdds<'released'>)
              : {}),
            ...(autoReleaseAt ? ({ autoReleaseAt } satisfies FleetAdds<'autoReleaseAt'>) : {}),
            ...(modelWait ? ({ modelWait } satisfies FleetAdds<'modelWait'>) : {})
          }
        }
      })
      return { runtimeEpoch: runtime.parts.host.getRuntimeId(), items }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationRelease',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationReleaseParams,
    handler: async (params, { runtime, authenticatedCallerFingerprint }) => {
      const attachment = requireHomeAttachment(
        runtime,
        params.dispatchId,
        authenticatedCallerFingerprint
      )
      const observation = await inspectRemoteAttachment(runtime, params.dispatchId)
      return releaseRemoteAttachment({
        runtime,
        attachment,
        observation,
        homeSettledState: params.homeSettledState
      })
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationRetain',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationDispatchParams,
    handler: (params, { runtime, authenticatedCallerFingerprint }) => {
      requireHomeAttachment(runtime, params.dispatchId, authenticatedCallerFingerprint)
      return exposeWorkerRetainReceipt(
        params.dispatchId,
        runtime.parts.orchestration
          .getOrchestrationDb()
          .terminalArchives.retainRemoteAttachmentTerminalResource(params.dispatchId)
      )
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationShow',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationDispatchParams,
    handler: async (
      params,
      { runtime, authenticatedCallerFingerprint }
    ): Promise<RpcResultByMethod['orchestration.federationShow']> => {
      const attachment = requireHomeAttachment(
        runtime,
        params.dispatchId,
        authenticatedCallerFingerprint
      )
      const observation = await observeRemoteAttachmentLiveness(runtime, params.dispatchId)
      const modelWait =
        observation.status === 'live' && observation.exact
          ? readWorkerModelWaitStall(params.dispatchId)
          : undefined
      return {
        dispatchId: params.dispatchId,
        runtimeEpoch: runtime.parts.host.getRuntimeId(),
        attachment: exposeRemoteAttachment(attachment),
        autoReleaseAt: runtime.parts.orchestration
          .getOrchestrationDb()
          .terminalAutoRelease.getLiveWorkerTerminalAutoReleaseAt(params.dispatchId),
        keptOpen: isUserKeptWorkerTerminalOwner(
          runtime.parts.orchestration.getOrchestrationDb(),
          params.dispatchId
        ),
        terminal: observation.exact ? observation.terminal : null,
        observation: {
          status: observation.status,
          exactWorker: observation.exact,
          ...(observation.reason
            ? ({ reason: observation.reason } satisfies ShowAdds<'reason'>)
            : {}),
          ...(observation.agentWait !== undefined
            ? ({ agentWait: observation.agentWait } satisfies ShowAdds<'agentWait'>)
            : {}),
          ...(modelWait ? ({ modelWait } satisfies ShowAdds<'modelWait'>) : {})
        }
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationRead',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationReadParams,
    handler: async (
      params,
      { runtime, authenticatedCallerFingerprint }
    ): Promise<RpcResultByMethod['orchestration.federationRead']> => {
      requireHomeAttachment(runtime, params.dispatchId, authenticatedCallerFingerprint)
      const observation = await inspectRemoteAttachment(runtime, params.dispatchId)
      // Only exited proves death; an unverifiable terminal may still be readable after stop-contact loss.
      if (!observation.exact || !observation.terminal || observation.status === 'exited') {
        throw new OrchestrationError(
          'worker_identity_changed',
          `Remote Dispatch ${params.dispatchId} no longer resolves to its exact process.`
        )
      }
      return {
        dispatchId: params.dispatchId,
        runtimeEpoch: runtime.parts.host.getRuntimeId(),
        terminal: await runtime.parts.queries.readTerminal(observation.terminal.handle, {
          cursor: params.cursor,
          limit: params.limit
        })
      }
    }
  }),
  defineLocalOnlyOrchestrationMethod({
    name: 'orchestration.federationReadArchive',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationArchiveReadParams,
    handler: async (params, { runtime, authenticatedCallerFingerprint }) => {
      if (!authenticatedCallerFingerprint) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Remote Dispatch ${params.dispatchId} was not found for this Run home.`
        )
      }
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const snapshot = await orchestrationReader().read(db, 'federationArchiveReadSnapshot', {
        dispatchId: params.dispatchId,
        callerFingerprint: authenticatedCallerFingerprint
      })
      if (snapshot.kind === 'not_found') {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Remote Dispatch ${params.dispatchId} was not found for this Run home.`
        )
      }
      await assertArchiveSessionsNotDeleted(
        runtime,
        params.dispatchId,
        snapshot.candidateSessionIds
      )
      if (snapshot.kind === 'attachment') {
        const output = await readRemoteAttachmentArchive({
          runtime,
          attachment: snapshot.attachment,
          source: params.source,
          cursor: params.cursor,
          limit: params.limit,
          liveness: snapshot.attachment.stage === 'released' ? 'exited' : 'unverifiable',
          prefetchedArchive: snapshot.archive,
          prefetchedStructuredIdentity: snapshot.structuredIdentity
        })
        if (!output || output.archived !== true) {
          const active =
            !['releasing', 'unknown', 'released'].includes(snapshot.attachment.stage) &&
            (!WORKER_SETTLED_STATE_SET.has(snapshot.attachment.state) ||
              (await observeRemoteAttachmentLiveness(runtime, params.dispatchId)).status === 'live')
          throw archiveUnavailableError(params.dispatchId, active)
        }
        return {
          dispatchId: params.dispatchId,
          runtimeEpoch: runtime.parts.host.getRuntimeId(),
          output
        }
      }
      if (snapshot.neverStartedWithoutOutput) {
        throw new OrchestrationError(
          'worker_never_started',
          `Worker Dispatch ${params.dispatchId} never started.`
        )
      }
      const { resource } = snapshot
      const workerState = snapshot.worker?.state ?? 'unsupervised'
      const isSettled = snapshot.worker
        ? WORKER_SETTLED_STATE_SET.has(workerState)
        : SETTLED_DISPATCH_CONTEXT_STATUSES.has(snapshot.dispatch.status)
      const readCommon = {
        dispatchId: params.dispatchId,
        workerState,
        source: params.source,
        cursor: params.cursor,
        limit: params.limit,
        prefetchedArchive: snapshot.archive,
        prefetchedStructuredIdentity: snapshot.structuredIdentity
      }
      let output = null
      let settledTerminalLive = false
      if (snapshot.isPriorOwner) {
        // Prior-owner reads use only this dispatch's frozen archive, never v3 live references or the follow-up's session.
        if (resource && snapshot.archive && !isWorkerOutputReference(snapshot.archive)) {
          output = await readArchivedWorkerOutput({
            db,
            resource,
            ...readCommon,
            liveness: 'exited'
          })
        }
      } else if (
        resource &&
        ['releasing', 'unknown', 'released'].includes(resource.release_state)
      ) {
        if (isStructuredWorkerHandle(resource.terminal_handle)) {
          await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
        }
        output = await readArchivedWorkerOutput({
          db,
          resource,
          ...readCommon,
          liveness: resource.release_state === 'released' ? 'exited' : 'unverifiable'
        })
      } else if (resource && isSettled) {
        if (runtime.parts.records.getLiveTerminalPaneKey(resource.terminal_handle) === null) {
          output = await readSettledMissingWorkerOutput({ db, resource, ...readCommon })
        } else {
          const observation = await inspectWorkerTerminal(runtime, db, params.dispatchId)
          if (
            (!observation.exact && observation.status === 'missing') ||
            (observation.exact && observation.status === 'exited')
          ) {
            output = await readSettledMissingWorkerOutput({ db, resource, ...readCommon })
          } else {
            settledTerminalLive = observation.exact
          }
        }
      }
      if (!output || output.archived !== true) {
        const releasingOrReleased =
          resource !== null && ['releasing', 'unknown', 'released'].includes(resource.release_state)
        const active =
          !snapshot.isPriorOwner && !releasingOrReleased && (!isSettled || settledTerminalLive)
        throw archiveUnavailableError(params.dispatchId, active)
      }
      return {
        dispatchId: params.dispatchId,
        runtimeEpoch: runtime.parts.host.getRuntimeId(),
        output
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationReadOutput',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationOutputReadParams,
    handler: async (
      params,
      { runtime, authenticatedCallerFingerprint }
    ): Promise<RpcResultByMethod['orchestration.federationReadOutput']> => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const attachment = requireHomeAttachment(
        runtime,
        params.dispatchId,
        authenticatedCallerFingerprint
      )
      const storedArchive = db.terminalArchives.getWorkerTerminalArchive(attachment.dispatch_id)
      if (storedArchive) {
        const archivedObservation =
          attachment.stage === 'released'
            ? null
            : await inspectRemoteAttachment(runtime, params.dispatchId)
        const output = await readRemoteAttachmentArchive({
          runtime,
          attachment,
          source: params.source,
          cursor: params.cursor,
          limit: params.limit,
          liveness:
            attachment.stage === 'released' || archivedObservation?.status === 'exited'
              ? 'exited'
              : archivedObservation?.exact && archivedObservation.terminal
                ? archivedObservation.status === 'live'
                  ? 'live'
                  : 'unverifiable'
                : 'unverifiable'
        })
        if (output) {
          return {
            dispatchId: params.dispatchId,
            runtimeEpoch: runtime.parts.host.getRuntimeId(),
            output
          }
        }
      }
      const observation = await inspectRemoteAttachment(runtime, params.dispatchId)
      if (!observation.exact || !observation.terminal) {
        throw new OrchestrationError(
          'worker_identity_changed',
          `Remote Dispatch ${params.dispatchId} no longer resolves to its exact process.`
        )
      }
      const output = await readExactWorkerOutput({
        runtime,
        dispatchId: params.dispatchId,
        terminalHandle: observation.terminal.handle,
        workerState: attachment.state,
        terminalStatus:
          observation.status === 'exited'
            ? 'exited'
            : observation.status === 'unverifiable'
              ? 'unknown'
              : 'running',
        terminalLiveness:
          observation.status === 'unverifiable'
            ? 'unverifiable'
            : observation.status === 'exited'
              ? 'exited'
              : 'live',
        attachedAt: attachment.created_at,
        source: params.source,
        cursor: params.cursor,
        limit: params.limit
      })
      const afterRead = await inspectRemoteAttachment(runtime, params.dispatchId)
      if (!afterRead.exact) {
        throw new OrchestrationError(
          'worker_identity_changed',
          `Remote Dispatch ${params.dispatchId} changed process while output was read.`
        )
      }
      return {
        dispatchId: params.dispatchId,
        runtimeEpoch: runtime.parts.host.getRuntimeId(),
        output
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.federationStop',
    access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FederationDispatchParams,
    handler: async (params, { runtime, authenticatedCallerFingerprint, orchestrationMutation }) => {
      requireHomeAttachment(runtime, params.dispatchId, authenticatedCallerFingerprint)
      // Helpers this worker started on this host are only in this host's database.
      return withStoppedHelpers(
        runtime,
        params.dispatchId,
        orchestrationMutation,
        await stopRemoteAttachment(runtime, params)
      )
    }
  })
]

function exposeRemoteAttachment(attachment: RemoteDispatchAttachmentRow) {
  return {
    ...attachment,
    effects: JSON.parse(attachment.effects) as unknown[],
    residualResources: JSON.parse(attachment.residual_resources) as unknown[]
  }
}
