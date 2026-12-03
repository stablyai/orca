import * as z from 'zod'
import {
  PIPELINE_EVENT_STREAM_CAPABILITY,
  PIPELINE_EVENT_STREAM_METHODS as methods,
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  PipelineEventAck,
  PipelineEventCliFrame,
  type PipelineEventCursor,
  PipelineEventError,
  PipelineEventPage,
  PipelineEventPageRequest,
  PipelineEventsLost,
  PipelineEventSelector,
  PipelineEventSnapshot,
  PipelineEventStreamFrame,
  PipelineEventSubscribe
} from '../../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  getPublishedHostDescriptor,
  readExistingHostInstallationId
} from '../../../hosts/platform-probe/host-descriptor'
import type { PipelineV2EventReadScope } from '../../../pipelines/v2/pipeline-v2-event-journal'
import { PipelineEventSubscriptions } from '../../../pipelines/pipeline-event-subscriptions'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { scopedPipelineV2 } from './pipeline-v2-scope'

const subscriptions = new WeakMap<RpcContext['runtime'], PipelineEventSubscriptions>()

function activeSubscriptions(runtime: RpcContext['runtime']) {
  let service = subscriptions.get(runtime)
  if (!service) {
    service = new PipelineEventSubscriptions()
    subscriptions.set(runtime, service)
  }
  return service
}

function principal(ctx: RpcContext) {
  if (ctx.pairedDeviceId) {
    return `paired:${ctx.pairedDeviceId}`
  }
  if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
    throw new Error('permission_denied')
  }
  return 'owner'
}

async function eventSource(ctx: RpcContext, input: PipelineEventSelector) {
  principal(ctx)
  const runtimeId = ctx.runtime.getRuntimeId()
  const hostId =
    getPublishedHostDescriptor(runtimeId)?.installationId ??
    (await readExistingHostInstallationId(getAppEnvironment().getPath('userData')))
  if (!hostId) {
    throw new Error('pipeline_stream_identity_unavailable')
  }
  const store = ctx.runtime.pipelineRuntime.store
  const read = async <T>(project: (scope: PipelineV2EventReadScope) => T | Promise<T>) => {
    ctx.assertCurrentAuthorization?.()
    const run = await scopedPipelineV2(ctx, input)
    ctx.assertCurrentAuthorization?.()
    const { id, instanceId, projectId, hostId: workspaceHostId } = run.workspace
    const result = await project({
      hostId,
      runId: run.id,
      workspace: { id, instanceId, projectId, hostId: workspaceHostId }
    })
    ctx.assertCurrentAuthorization?.()
    return result
  }
  return {
    readSnapshot: () => read((scope) => store.eventStreamSnapshotV2(scope)),
    readPage: (cursor: PipelineEventCursor, limit: number) =>
      read((scope) => store.eventStreamPageV2({ ...scope, cursor, limit })),
    onWake: (wake: () => void) =>
      ctx.runtime.onClientEvent(
        (event) => {
          if (
            event.type === 'pipelinesChanged' &&
            event.runId === input.id &&
            event.projectId === input.projectId &&
            event.instanceId === input.expectedInstanceId
          ) {
            wake()
          }
        },
        { consumesTerminalSideEffects: false }
      )
  }
}

async function eventResult<T>(read: () => T | Promise<T>): Promise<T | PipelineEventError> {
  try {
    return await read()
  } catch (error) {
    const code = PipelineEventError.shape.code.safeParse(
      error instanceof Error ? error.message : ''
    )
    return {
      schemaVersion,
      type: 'error',
      code: code.success ? code.data : 'pipeline_stream_unavailable'
    }
  }
}

export const PIPELINE_EVENT_METHODS = [
  defineMethod({
    name: methods.describe,
    permission: 'workspace',
    params: null,
    handler: () => ({
      schemaVersion,
      capability: PIPELINE_EVENT_STREAM_CAPABILITY,
      methods,
      schemas: {
        selector: z.toJSONSchema(PipelineEventSelector),
        pageRequest: z.toJSONSchema(PipelineEventPageRequest, { io: 'input' }),
        subscribe: z.toJSONSchema(PipelineEventSubscribe),
        ack: z.toJSONSchema(PipelineEventAck),
        snapshot: z.toJSONSchema(z.union([PipelineEventSnapshot, PipelineEventError])),
        page: z.toJSONSchema(z.union([PipelineEventPage, PipelineEventsLost, PipelineEventError])),
        stream: z.toJSONSchema(PipelineEventStreamFrame),
        cli: z.toJSONSchema(PipelineEventCliFrame)
      }
    })
  }),
  defineMethod({
    name: methods.snapshot,
    permission: 'workspace',
    params: PipelineEventSelector,
    handler: (input, ctx) =>
      eventResult(async () => {
        const source = await eventSource(ctx, input)
        return await source.readSnapshot()
      })
  }),
  defineMethod({
    name: methods.page,
    permission: 'workspace',
    params: PipelineEventPageRequest,
    handler: (input, ctx) =>
      eventResult(
        async () => await (await eventSource(ctx, input)).readPage(input.cursor, input.limit)
      )
  }),
  defineStreamingMethod({
    name: methods.subscribe,
    permission: 'workspace',
    params: PipelineEventSubscribe,
    handler: async (input, ctx, emit) => {
      const error = await eventResult(async () => {
        const source = await eventSource(ctx, input)
        await activeSubscriptions(ctx.runtime).follow({
          readPage: source.readPage,
          onWake: source.onWake,
          cursor: input.cursor,
          principal: principal(ctx),
          signal: ctx.signal,
          emit
        })
      })
      if (error && !ctx.signal?.aborted) {
        emit(error)
      }
    }
  }),
  defineMethod({
    name: methods.ack,
    permission: 'workspace',
    params: PipelineEventAck,
    handler: (input, ctx) =>
      eventResult(() => activeSubscriptions(ctx.runtime).ack(input, principal(ctx)))
  })
] as const
