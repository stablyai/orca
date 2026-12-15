// Execution-host async RPC handlers for Antigravity Swarm reads, paging, member transcripts,
// safe chunked screenshot reads, and ref-counted streaming subscriptions.

import { SHARE_SELF } from '../../../../../shared/bots/bot-share-rpc-methods'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  AntigravitySwarmMemberTranscriptParams,
  AntigravitySwarmMessagesParams,
  AntigravitySwarmReadFrameParams,
  AntigravitySwarmReadParams,
  AntigravitySwarmSubscribeParams,
  AntigravitySwarmUnsubscribeParams,
  type AntigravitySwarmMemberTranscriptResult,
  type AntigravitySwarmMessagesResult,
  type AntigravitySwarmReadFrameResult,
  type AntigravitySwarmReadResult
} from '../../../../../shared/rpc-contract/antigravity-swarm/antigravity-swarm-params'
import { SWARM_DEFAULT_REPLY_BUDGET_BYTES } from '../../../../antigravity/antigravity-swarm-reply-budget'
import { antigravitySwarmStore } from '../../../../antigravity/antigravity-swarm-store'
import { antigravitySwarmWatcher } from '../../../../antigravity/antigravity-swarm-watcher'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { supportsStructuredSessions } from '../structured-sessions/creation/structured-agent-session-gate'
import {
  buildSwarmWatcherResolver,
  resolveSwarmTarget,
  SHARE_BY_SWARM_TARGET
} from './antigravity-swarm-target-resolution'

const FRAME_REPLY_FIELDS_BYTES = 512

function replyBudgetFor(ctx: RpcContext): number {
  return ctx.clientKind && ctx.requestId
    ? remoteRpcContentBudget(ctx.requestId)
    : SWARM_DEFAULT_REPLY_BUDGET_BYTES
}

/** Ties a swarm stream to transport abort and request-id unsubscribe (`antigravitySwarm.unsubscribe`). */
function bindSwarmStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void
): { isClosed: () => boolean; close: () => void } {
  let closed = false
  let releaseStream = (): void => {}
  const onAbort = (): void => releaseStream()
  const cleanup = (): void => {
    closed = true
    ctx.signal?.removeEventListener('abort', onAbort)
    onClose()
  }
  const registration =
    typeof ctx.runtime.registerOwnedSubscriptionCleanup === 'function'
      ? ctx.runtime.registerOwnedSubscriptionCleanup(
          subscriptionId,
          cleanup,
          ctx.connectionId,
          ctx.requestId
        )
      : (() => {
          ctx.runtime.registerSubscriptionCleanup(
            subscriptionId,
            cleanup,
            ctx.connectionId,
            ctx.requestId
          )
          return { releaseIfCurrent: () => ctx.runtime.cleanupSubscription(subscriptionId) }
        })()
  releaseStream = registration.releaseIfCurrent
  ctx.signal?.addEventListener('abort', onAbort, { once: true })
  if (ctx.signal?.aborted) {
    onAbort()
  }
  return { isClosed: () => closed, close: () => releaseStream() }
}

let swarmSubSeq = 0

export const ANTIGRAVITY_SWARM_METHODS = [
  defineMethod({
    name: 'antigravitySwarm.read',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmReadParams,
    handler: async (params, ctx): Promise<AntigravitySwarmReadResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: true, status: 'none' }
      }
      return antigravitySwarmStore.readSwarm(resolved.located, {
        etag: params.etag,
        tail: params.tail,
        sinceSeq: params.sinceSeq,
        knownCount: params.knownCount,
        rosterKey: params.rosterKey,
        includeRaw: params.includeRaw,
        maxReplyBytes: replyBudgetFor(ctx)
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.messages',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmMessagesParams,
    handler: async (params, ctx): Promise<AntigravitySwarmMessagesResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: true, stale: true, rosterKey: '' }
      }
      return antigravitySwarmStore.readEarlierMessages(resolved.located, {
        rosterKey: params.rosterKey,
        before: params.before,
        beforeSeq: params.beforeSeq,
        limit: params.limit,
        fromSeq: params.fromSeq,
        maxReplyBytes: replyBudgetFor(ctx)
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.memberTranscript',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmMemberTranscriptParams,
    handler: async (params, ctx): Promise<AntigravitySwarmMemberTranscriptResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: false, error: 'session_not_found' }
      }
      return antigravitySwarmStore.readMemberTranscript(resolved.located, {
        memberName: params.memberName,
        limit: params.limit,
        beforeStep: params.beforeStep
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.readFrame',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmReadFrameParams,
    handler: async (params, ctx): Promise<AntigravitySwarmReadFrameResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved.error === 'unsupported_location'
          ? { ok: false, error: 'unsupported_location' }
          : { ok: false, error: 'not_found' }
      }
      if (!resolved.located) {
        return { ok: false, error: 'not_found' }
      }
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      const windowBytes =
        budget === undefined ? undefined : Math.floor((budget - FRAME_REPLY_FIELDS_BYTES) / 4) * 3
      return antigravitySwarmStore.readFrame(resolved.located, {
        framePath: params.framePath,
        offset: params.offset,
        maxBytes: params.maxBytes,
        windowBytes
      })
    }
  }),
  defineStreamingMethod({
    name: 'antigravitySwarm.subscribe',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmSubscribeParams,
    handler: async (params, ctx, emit) => {
      if (params.target.kind === 'session' && !supportsStructuredSessions(ctx)) {
        emit({ type: 'error', reason: 'unavailable' })
        return
      }
      const seq = ++swarmSubSeq
      const subscriptionId = `antigravity-swarm:${ctx.connectionId ?? 'local'}:${seq}`
      let dispose = (): void => {}
      const stream = bindSwarmStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const { key, resolver } = buildSwarmWatcherResolver(ctx, params.target)
      dispose = antigravitySwarmWatcher.subscribe(key, resolver, {
        tail: params.tail,
        maxEventBytes: replyBudgetFor(ctx),
        emit,
        onOversize: () => {
          try {
            emit({ type: 'end' })
          } catch {
            // ignore emit failures during oversize teardown
          }
          stream.close()
        }
      })
      if (stream.isClosed()) {
        dispose()
      }
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.unsubscribe',
    permission: 'workspace',
    share: SHARE_SELF,
    params: AntigravitySwarmUnsubscribeParams,
    handler: async ({ subscriptionId }, ctx) => {
      ctx.runtime.releaseSubscriptionByRequest(ctx.connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
] as const
