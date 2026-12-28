import {
  WorkerSendFilesParams,
  WorkerShareParams,
  WorkerTransferApplyParams,
  WorkerTransferBasesParams,
  WorkerTransferChunkParams,
  WorkerTransferDiscardParams,
  WorkerTransferHavesParams,
  WorkerTransferListParams,
  WorkerTransferNoteParams,
  WorkerTransferPackParams,
  WorkerTransferReadParams,
  WorkerTransferReceiveParams
} from '#shared/rpc-contract/orchestration/orchestration-worker-transfer-params'
import type { RpcContext } from '../../core'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

const NO_EFFECTS = { effectsApplied: false } as const
const STEP = { kind: 'writes', targets: {} } as const

function refusePeer(ctx: RpcContext): void {
  if (ctx.orchestrationCaller?.kind === 'peer') {
    throw new OrchestrationError(
      'forbidden',
      'Transfers are run by the Orca coordinating the Run. No effects were applied.',
      NO_EFFECTS
    )
  }
}

/**
 * The host steps are for the paired Orca coordinating a Run here, and only about that Run's
 * workers: a worker named must be one of its Run on this host.
 */
function requirePeerRun(ctx: RpcContext, dispatchId: string | null): void {
  const caller = ctx.orchestrationCaller
  if (caller?.kind !== 'peer') {
    throw new OrchestrationError(
      'permission_denied',
      'Only the Orca coordinating this Run moves its transfers. No effects were applied.',
      NO_EFFECTS
    )
  }
  if (dispatchId === null) {
    return
  }
  const dispatch = ctx.runtime.parts.orchestration
    .getOrchestrationDb()
    .dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || dispatch.run_id !== caller.peerRun.run_id) {
    throw new OrchestrationError(
      'permission_denied',
      `${dispatchId} is not a worker of the Run ${caller.peerRun.home_label} coordinates here. No effects were applied.`,
      NO_EFFECTS
    )
  }
}

const host = () => import('../../../orchestration/transfer/worker-transfer-host')
const home = () => import('../../../orchestration/transfer/worker-transfer-home-request')
const staging = () => import('../../../orchestration/transfer/worker-transfer-staging')

/** share, send-files and their list, on the coordinator; the host steps it calls on each side. */
export const ORCHESTRATION_WORKER_TRANSFER_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerShare',
    access: { kind: 'writes', caller: 'from', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerShareParams,
    handler: async (params, ctx) => {
      refusePeer(ctx)
      const queued = (await home()).queueTransferHome(ctx.runtime, ctx, {
        kind: 'share',
        ...params
      })
      if (queued) {
        return queued
      }
      const { shareWorkerCommits } =
        await import('../../../orchestration/transfer/worker-transfer-commands')
      return shareWorkerCommits(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerSendFiles',
    access: { kind: 'writes', caller: 'from', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerSendFilesParams,
    handler: async (params, ctx) => {
      refusePeer(ctx)
      const queued = (await home()).queueTransferHome(ctx.runtime, ctx, {
        kind: 'send-files',
        ...params
      })
      if (queued) {
        return queued
      }
      const { sendWorkerFiles } =
        await import('../../../orchestration/transfer/worker-transfer-commands')
      return sendWorkerFiles(ctx.runtime, params, ctx)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferList',
    access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferListParams,
    handler: async (params, { runtime }) => {
      const { listWorkerTransfers } =
        await import('../../../orchestration/db/worker-dispatch/worker-transfer-store')
      return {
        transfers: listWorkerTransfers(
          runtime.parts.orchestration.getOrchestrationDb(),
          params.dispatch,
          params.limit ?? 50
        )
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferBases',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferBasesParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, params.dispatch)
      return (await host()).hostShareBases(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferHaves',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferHavesParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, params.dispatch)
      return (await host()).hostHeldCommits(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferPack',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferPackParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, params.dispatch)
      return (await host()).hostPack(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferRead',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferReadParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, null)
      return (await staging()).readStagedChunk(params.transferId, params.offset)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferReceive',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferReceiveParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, null)
      const { userDataPath } = await host()
      await (await staging()).beginIncoming(userDataPath(), params.transferId, params)
      return { ok: true }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferChunk',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferChunkParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, null)
      return (await staging()).writeIncomingChunk(
        params.transferId,
        params.offset,
        params.contentBase64
      )
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferApply',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferApplyParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, params.dispatch)
      return (await host()).hostApply(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferNote',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferNoteParams,
    handler: async (params, ctx) => {
      const { transfer } = params
      if (
        transfer.fromDispatchId !== params.dispatch &&
        transfer.toDispatchId !== params.dispatch
      ) {
        throw new OrchestrationError(
          'invalid_argument',
          `The transfer noted is not from or to ${params.dispatch}. No effects were applied.`,
          NO_EFFECTS
        )
      }
      requirePeerRun(ctx, params.dispatch)
      // Every worker it names that runs here is of that Run: never a record about another Run's.
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      for (const named of [transfer.fromDispatchId, transfer.toDispatchId]) {
        if (named && db.dispatches.getDispatchContextById(named)) {
          requirePeerRun(ctx, named)
        }
      }
      const { noteWorkerTransfer } =
        await import('../../../orchestration/db/worker-dispatch/worker-transfer-store')
      const { createdAt, ...recorded } = transfer
      noteWorkerTransfer(ctx.runtime.parts.orchestration.getOrchestrationDb(), recorded, createdAt)
      return { ok: true }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerTransferDiscard',
    access: STEP,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerTransferDiscardParams,
    handler: async (params, ctx) => {
      requirePeerRun(ctx, null)
      await (await staging()).discardStaged(params.transferId)
      return { ok: true }
    }
  })
]
