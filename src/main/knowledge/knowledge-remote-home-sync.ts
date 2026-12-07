import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { retainedKnowledgeLaunchIndexKey } from './knowledge-remote-launch-index'
import { readRemoteKnowledgeContext } from './knowledge-remote-context-read'
import type { KnowledgeInvocationAuthority } from './knowledge-worker-client'
import { z } from 'zod'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import {
  knowledgeRemoteDescriptorSchema,
  knowledgeRemoteOperationSchema,
  knowledgeRemoteChunkSchema,
  type KnowledgeRemoteDescriptor
} from '../../shared/knowledge/knowledge-remote-protocol'
import { knowledgeRemoteHomeAuthority } from './knowledge-remote-home-authority'
import { remoteServerPin } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import { knowledgeRuntime } from './knowledge-runtime'
import {
  RemoteKnowledgeTransfer,
  remoteKnowledgeBytes,
  remoteKnowledgeChunk
} from './knowledge-remote-transfer'

const pageSchema = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1).max(200).optional(),
    knowledgeCalls: z.array(knowledgeRemoteDescriptorSchema).max(32).optional()
  })
)
const receiptSchema = lazyZodSchema(() =>
  z.strictObject({
    offset: z.number().int().nonnegative(),
    complete: z.boolean()
  })
)
type CachedResponse = {
  bytes: Buffer
  authority?: KnowledgeInvocationAuthority
  rejection?: string
  rootDispatchId: string
  route: KnowledgeRemoteDescriptor['route']
}
const responses = new WeakMap<object, Map<string, CachedResponse>>()
const activeCalls = new WeakMap<object, Set<string>>()

export async function syncRemoteKnowledgeCalls(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getOrchestrationDb'
    | 'resolveOrchestrationWorkerServer'
    | 'callOrchestrationWorkerServer'
    | 'ensureStructuredAgentSessionHost'
    | 'bots'
  >,
  server: OrchestrationWorkerServer,
  page: unknown,
  isCurrent: () => boolean
): Promise<void> {
  const parsed = pageSchema.parse(page)
  const calls = parsed.knowledgeCalls ?? []
  const scope = parsed.dispatchId
    ? { rootDispatchId: parsed.dispatchId, route: 'federated' }
    : { rootDispatchId: null, route: 'remote-owned' }
  const db = runtime.getOrchestrationDb()
  const cache = responses.get(db) ?? new Map<string, CachedResponse>()
  responses.set(db, cache)
  const active = activeCalls.get(db) ?? new Set<string>()
  activeCalls.set(db, active)
  const callServer = (method: string, params: unknown) => {
    if (!isCurrent() || runtime.getOrchestrationDb() !== db) {
      throw new Error('Knowledge relay is no longer current')
    }
    return runtime.callOrchestrationWorkerServer(
      server.environmentId,
      method,
      params,
      15_000,
      undefined,
      {
        expectedEnvironmentPairingRevision: server.pairingRevision
      }
    )
  }
  const pending = new Set(calls.map((call) => `${server.environmentId}:${call.callId}`))
  for (const [key, value] of cache) {
    if (
      key.startsWith(`${server.environmentId}:`) &&
      !pending.has(key) &&
      (!scope?.rootDispatchId || value.rootDispatchId === scope.rootDispatchId) &&
      (!scope?.route || value.route === scope.route) &&
      !active.has(key)
    ) {
      cache.delete(key)
    }
  }
  for (const descriptor of calls) {
    if (!isCurrent()) {
      return
    }
    const key = `${server.environmentId}:${descriptor.callId}`
    if (active.has(key)) {
      continue
    }
    active.add(key)
    try {
      let cached = cache.get(key)
      if (!cached) {
        let authority: KnowledgeInvocationAuthority | undefined
        let response: Buffer
        try {
          authority = await knowledgeRemoteHomeAuthority(
            runtime,
            {
              callId: descriptor.callId,
              memoryFlush: descriptor.memoryFlush,
              conversationId: descriptor.conversationId,
              dispatchId: descriptor.dispatchId,
              peerRunId: descriptor.peerRunId,
              rootDispatchId: descriptor.rootDispatchId,
              route: descriptor.route,
              runtimeEpoch: descriptor.runtimeEpoch,
              origin: descriptor.origin
            },
            remoteServerPin(server),
            isCurrent
          )
          const transfer = new RemoteKnowledgeTransfer()
          let bytes: Buffer | null = null
          while (!bytes) {
            const chunk = knowledgeRemoteChunkSchema.parse(
              await callServer('orchestration.knowledgeReadCall', {
                callId: descriptor.callId,
                offset: transfer.offset
              })
            )
            if (chunk.total !== descriptor.total || chunk.sha256 !== descriptor.sha256) {
              throw new Error('Remote Knowledge request identity changed')
            }
            bytes = transfer.accept(chunk)
            authority.assertCurrent()
          }
          const operation = knowledgeRemoteOperationSchema.parse(JSON.parse(bytes.toString('utf8')))
          const target = knowledgeRuntime()
          let value: unknown
          if (operation.operation === 'sessionContext' || operation.operation === 'turnContext') {
            const context = await readRemoteKnowledgeContext(
              runtime,
              operation.input,
              authority,
              operation.input.includeIndex && operation.input.initialContext
                ? retainedKnowledgeLaunchIndexKey(db, descriptor)
                : undefined
            )
            value = operation.operation === 'sessionContext' ? (context?.text ?? null) : context
          } else {
            value = await target.worker.call(
              { ...operation, registryDirectory: target.registryDirectory },
              authority
            )
          }
          response = remoteKnowledgeBytes({ ok: true, value })
        } catch (error) {
          authority = undefined
          response = remoteKnowledgeBytes({
            ok: false,
            error: (error instanceof Error ? error.message : String(error)).slice(0, 4096)
          })
        }
        if (
          cache.size >= 32 ||
          [...cache.values()].reduce((sum, value) => sum + value.bytes.length, 0) +
            response.length >
            32 * 1024 * 1024
        ) {
          throw new Error('Remote Knowledge response cache is full')
        }
        cached = {
          bytes: response,
          authority,
          rootDispatchId: descriptor.rootDispatchId,
          route: descriptor.route
        }
        cache.set(key, cached)
      }
      if (cached.rejection) {
        await callServer('orchestration.knowledgeReject', {
          callId: descriptor.callId,
          error: cached.rejection
        })
        cache.delete(key)
        continue
      }
      const response = cached.bytes
      let offset = 0
      while (offset < response.length) {
        try {
          cached.authority?.assertCurrent()
          await cached.authority?.revalidate?.()
        } catch {
          cached.rejection =
            'Knowledge authority changed or was revoked; inspect the original write request before retrying'
          cached.bytes = Buffer.alloc(0)
          cached.authority = undefined
          await callServer('orchestration.knowledgeReject', {
            callId: descriptor.callId,
            error: cached.rejection
          })
          break
        }
        const chunk = remoteKnowledgeChunk(response, offset)
        const receipt = receiptSchema.parse(
          await callServer('orchestration.knowledgeRespond', { callId: descriptor.callId, chunk })
        )
        const expected = offset + Buffer.from(chunk.data, 'base64').length
        if (
          receipt.offset < expected ||
          receipt.offset > response.length ||
          receipt.complete !== (receipt.offset === response.length)
        ) {
          throw new Error('Remote Knowledge response acknowledgment changed')
        }
        offset = receipt.offset
      }
      cache.delete(key)
    } finally {
      active.delete(key)
    }
  }
}
