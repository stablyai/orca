import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { recordMobileViewOpened } from '../../../../telemetry/mobile-client-telemetry'
import type {
  NativeChatTranscriptFrame,
  NativeChatTranscriptPage
} from '../../../../../shared/native-chat/transcript/streaming/native-chat-transcript-frames'
import {
  resolveNativeChatTranscriptAgent,
  type NativeChatTranscriptAgent
} from '../../../../../shared/native-chat/native-chat-agent-support'
import { MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import { subscribeNativeChatTranscript } from '../../../../native-chat/transcript-watch'
import { readNativeChatTranscriptTail } from '../../../../native-chat/transcript-tail-reader'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from '../../../../native-chat/transcript-watching/transcript-watch-contract'
import { nativeChatTranscriptPathOnExecutionHost } from '../../../../native-chat/transcript-filesystem/ssh-transcript-path'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { sanitizeNativeChatRpcBlock } from './native-chat-rpc-block-sanitize'
import {
  boundNativeChatRpcPageByBytes,
  nativeChatRpcAppendBatches,
  openCodeHistoryBudget,
  windowNativeChatRpcMessages
} from './native-chat-rpc-page-bounds'
import { resumeIndex } from './native-chat-resume-index'
import {
  MOBILE_NATIVE_CHAT_MAX_WINDOW,
  NativeChatSession,
  NativeChatUnsubscribe
} from '../../../../../shared/rpc-contract/native-chat/native-chat-params'
import { HOST_COPY } from '../../../../../shared/host-copy/host-copy'

// Default to a small transcript tail for fast paired-client paint; clients page older history, while local IPC stays virtualized.
const MOBILE_NATIVE_CHAT_DEFAULT_WINDOW = 40

function sanitizeMessage(
  message: NativeChatMessage,
  clientKind: RpcContext['clientKind']
): NativeChatMessage {
  return {
    ...message,
    blocks: message.blocks.map((block) => sanitizeNativeChatRpcBlock(block, clientKind))
  }
}

function sanitizeForClient(
  messages: readonly NativeChatMessage[],
  clientKind: RpcContext['clientKind']
): NativeChatMessage[] {
  return messages.map((message) => sanitizeMessage(message, clientKind))
}

/** Window every RPC client by message count; keep whole transcript rows so a frame is never cut. */
function pageForClient(
  messages: readonly NativeChatMessage[],
  hasMore: boolean,
  beforeOffset: number,
  clientKind: RpcContext['clientKind'],
  limit: number,
  agent: NativeChatTranscriptAgent | null,
  budget: number | undefined
): NativeChatTranscriptPage {
  const windowed =
    agent === 'opencode'
      ? { messages, dropped: false }
      : windowNativeChatRpcMessages(
          messages,
          Math.min(Math.max(limit, 1), MOBILE_NATIVE_CHAT_MAX_WINDOW)
        )
  const sanitized = sanitizeForClient(windowed.messages, clientKind)
  const cursor = windowed.messages[0]
  const pageCursor = cursor?.transcriptOffset ?? cursor?.transcriptOrder
  const pageHasMore = hasMore || windowed.dropped
  const pageBeforeOffset = windowed.dropped && pageCursor !== undefined ? pageCursor : beforeOffset
  return budget === undefined
    ? { messages: sanitized, hasMore: pageHasMore, beforeOffset: pageBeforeOffset }
    : boundNativeChatRpcPageByBytes(sanitized, pageHasMore, pageBeforeOffset, budget)
}

export const NATIVE_CHAT_METHODS = [
  defineMethod({
    name: 'nativeChat.readSession',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: NativeChatSession,
    handler: async (params, { runtime, clientKind, signal }) => {
      const limit = params.limit ?? MOBILE_NATIVE_CHAT_DEFAULT_WINDOW
      const agent = resolveNativeChatTranscriptAgent(params.agent)
      const result = await readNativeChatTranscriptTail(
        {
          agent: params.agent,
          sessionId: params.sessionId,
          transcriptPath: nativeChatTranscriptPathOnExecutionHost(
            runtime.parts.agents.getAgentProviderSessionRows(),
            params.sessionId,
            params.transcriptPath
          ),
          limit,
          beforeOffset: params.beforeOffset,
          beforeSource: params.beforeSource,
          followCodexContinuation:
            params.capabilities?.transcriptContinuation === 1 &&
            params.capabilities.transcriptSourceOrder === 1,
          sourceOrder: params.capabilities?.transcriptSourceOrder === 1
        },
        signal
      )
      return 'messages' in result
        ? {
            ...pageForClient(
              result.messages,
              result.hasMore,
              result.beforeOffset,
              clientKind,
              limit,
              agent,
              openCodeHistoryBudget(agent)
            ),
            ...(result.lifecycle ? { lifecycle: result.lifecycle } : {})
          }
        : result
    }
  }),
  defineStreamingMethod({
    name: 'nativeChat.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: NativeChatSession,
    handler: async (
      params,
      { runtime, connectionId, clientKind, pairedDeviceId, signal },
      emitAny
    ) => {
      const emit = (frame: NativeChatTranscriptFrame): void => emitAny(frame)
      if (signal?.aborted) {
        return
      }
      let closed = false
      let unsubscribe = (): void => {}
      const setupController = new AbortController()
      // Drain a bounded tail first, then appended turns merged by id. Use the supplied cleanup token or legacy agent:sessionId so unsubscribe matches.
      const cleanupToken = params.subscriptionId ?? `${params.agent}:${params.sessionId}`
      const subscriptionId = `nativeChat:${connectionId ?? 'local'}:${cleanupToken}`
      const limit = params.limit ?? MOBILE_NATIVE_CHAT_DEFAULT_WINDOW
      const sourceOrder = params.capabilities?.transcriptSourceOrder === 1
      const agent = resolveNativeChatTranscriptAgent(params.agent)
      const historyBudget = openCodeHistoryBudget(agent)
      // Mobile shells end a stream on any frame over their cap, so mobile frames get the bridge's payload budget.
      const mobile = clientKind === 'mobile'
      const appendBudget = mobile ? MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES : historyBudget
      // Trimming a page needs a row cursor: OpenCode rows always carry one, JSONL rows only with source order.
      const pageHasCursor = agent === 'opencode' || sourceOrder
      const pageBudget =
        mobile && pageHasCursor ? MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES : historyBudget
      const cleanup = (): void => {
        if (closed) {
          return
        }
        closed = true
        signal?.removeEventListener('abort', handleAbort)
        setupController.abort()
        unsubscribe()
        emit({ type: 'end' })
      }
      function handleAbort(): void {
        runtime.parts.events.subscriptions.cleanup(subscriptionId)
      }
      signal?.addEventListener('abort', handleAbort, { once: true })
      runtime.parts.events.subscriptions.register(subscriptionId, cleanup, connectionId)
      if (signal?.aborted) {
        runtime.parts.events.subscriptions.cleanup(subscriptionId)
        return
      }
      if (closed) {
        return
      }
      const subscribeArgs: SubscribeNativeChatTranscriptArgs = {
        agent: params.agent,
        sessionId: params.sessionId,
        transcriptPath: nativeChatTranscriptPathOnExecutionHost(
          runtime.parts.agents.getAgentProviderSessionRows(),
          params.sessionId,
          params.transcriptPath
        ),
        initialLimit: limit,
        followCodexContinuation:
          params.capabilities?.transcriptContinuation === 1 &&
          params.capabilities.transcriptSourceOrder === 1,
        sourceOrder,
        onInitialSnapshot: (messages, hasMore, beforeOffset, error, lifecycle) => {
          if (closed) {
            return
          }
          const resumeAt = resumeIndex(messages, params.resumeAfter, agent)
          const resumed = resumeAt !== -1
          const replay = resumed ? messages.slice(resumeAt) : messages
          const pageHasMore = resumeAt > 0 || hasMore
          const pageOffset = resumed ? messages[resumeAt].transcriptOrder! : beforeOffset
          // A resumed replay merges only while it starts at the client's row, so it goes oldest-first and newer rows follow as appends.
          const [head, ...rest] =
            resumed && pageBudget !== undefined
              ? nativeChatRpcAppendBatches(sanitizeForClient(replay, clientKind), pageBudget)
              : []
          const page = head
            ? { messages: head, hasMore: pageHasMore, beforeOffset: pageOffset }
            : pageForClient(replay, pageHasMore, pageOffset, clientKind, limit, agent, pageBudget)
          // Emit initial-read errors so a watching view cannot remain loading forever.
          emit({
            type: 'snapshot',
            ...page,
            ...(resumed ? { resumed } : {}),
            ...(error ? { error } : {}),
            ...(lifecycle ? { lifecycle } : {})
          })
          for (const batch of rest) {
            emit({ type: 'appended', messages: batch })
          }
        },
        ...(params.capabilities?.transcriptPending === 1
          ? {
              onTranscriptPending: () => {
                if (!closed) {
                  emit({ type: 'snapshot', messages: [], hasMore: false, pending: true })
                }
              }
            }
          : {}),
        onReplace: (messages, hasMore, beforeOffset, lifecycle) => {
          if (closed) {
            return
          }
          emit({
            type: 'replacement',
            ...pageForClient(messages, hasMore, beforeOffset, clientKind, limit, agent, pageBudget),
            ...(lifecycle ? { lifecycle } : {})
          })
        },
        onAppend: (messages, lifecycle) => {
          if (closed) {
            return
          }
          const sanitized = sanitizeForClient(messages, clientKind)
          const batches =
            sanitized.length > 0 && appendBudget !== undefined
              ? nativeChatRpcAppendBatches(sanitized, appendBudget)
              : [sanitized]
          for (const batch of batches) {
            emit({
              type: 'appended',
              messages: batch,
              ...(lifecycle && batch === batches.at(-1) ? { lifecycle } : {})
            })
          }
        }
      }
      let subscription: NativeChatTranscriptSubscription
      try {
        subscription = await subscribeNativeChatTranscript(subscribeArgs, setupController.signal)
      } catch (error) {
        if (closed || setupController.signal.aborted) {
          return
        }
        throw error
      }
      // The connection may have closed while the file was being resolved.
      if (closed) {
        subscription.unsubscribe()
        return
      }
      if (!subscription.watching) {
        emit({
          type: 'snapshot',
          messages: [],
          hasMore: false,
          error: HOST_COPY.transcriptUnavailable
        })
      }
      unsubscribe = subscription.unsubscribe
      if (!subscription.watching) {
        return
      }
      recordMobileViewOpened(
        { clientKind, pairedDeviceId },
        {
          surface: 'chat',
          viewKey: `nativeChat:${params.agent}:${params.sessionId}`,
          agent: () => params.agent
        }
      )
    }
  }),
  defineMethod({
    name: 'nativeChat.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: NativeChatUnsubscribe,
    handler: async (params, { runtime, connectionId }) => {
      const connection = connectionId ?? 'local'
      if (params.subscriptionId) {
        runtime.parts.events.subscriptions.cleanup(
          `nativeChat:${connection}:${params.subscriptionId}`
        )
        return { unsubscribed: true }
      }
      runtime.parts.events.subscriptions.cleanupByPrefix(`nativeChat:${connection}:`)
      return { unsubscribed: true }
    }
  })
]
