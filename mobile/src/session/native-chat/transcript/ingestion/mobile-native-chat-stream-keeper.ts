import { RECONNECT_STABLE_STREAM_MS } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reconnect'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { buildNativeChatSubscriptionId } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-stream-unsubscribe'
import { subscribeConnectionRevival } from '../../../../diagnostics/connection/connection-revival-signal'
import { randomV4Uuid } from '../../../../platform/random-v4-uuid'
import { isMobileMethodUnavailableError } from '../../../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { transcriptReadCapabilities } from '../../agent-session/mobile-native-chat-page-read-operations'
import { mobileNativeChatResumePoint } from '../persistence/mobile-native-chat-transcript-cache'

// Finite: a relayed server that revoked this phone fails with the same code as one that restarted.
const RETRY_DELAYS_MS = [1_000, 5_000, 30_000] as const

type StreamFrame = {
  type?: string
  message?: string
  error?: string | { code?: string }
  messages?: unknown
  pending?: boolean
}

function isFinalRefusal({ error, message }: StreamFrame): boolean {
  const code = typeof error === 'object' ? error.code : undefined
  return code === 'unauthorized' || isMobileMethodUnavailableError(code, message)
}

/** Reopens a chat's stream when it ends under a live connection, where no reconnect would. */
export function keepMobileNativeChatStreamOpen(args: {
  client: RpcClient
  agent: string
  sessionId: string
  transcriptPath: string | null
  limit: number
  heldRows: () => readonly NativeChatMessage[]
  onFrame: (raw: unknown, resuming: boolean) => void
}): () => void {
  const { client, agent, sessionId, transcriptPath, limit } = args
  let stopped = false
  // No stream is open: a retry is waiting, or none is left.
  let down = false
  let retries = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let closeStream = (): void => {}

  const open = (): void => {
    down = false
    let ended = false
    let deliveredAt: number | null = null
    const resumeAfter = mobileNativeChatResumePoint(args.heldRows())
    const unsubscribe = client.subscribe(
      'nativeChat.subscribe',
      {
        agent,
        sessionId,
        limit,
        // Use a distinct token per stream so another viewer cannot evict this host feed.
        subscriptionId: buildNativeChatSubscriptionId(agent, sessionId, randomV4Uuid()),
        capabilities: { transcriptPending: 1, ...transcriptReadCapabilities(agent) },
        ...(transcriptPath ? { transcriptPath } : {}),
        ...(resumeAfter ? { resumeAfter } : {})
      },
      (raw) => {
        if (stopped || ended) {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is optional and only compared.
        const frame = raw as StreamFrame
        ended = frame.type === 'end' || frame.type === 'error'
        args.onFrame(raw, resumeAfter !== null)
        if (!ended) {
          if (Array.isArray(frame.messages) && !frame.pending && !frame.error) {
            deliveredAt ??= Date.now()
          }
          return
        }
        down = true
        closeStream()
        if (deliveredAt !== null && Date.now() - deliveredAt >= RECONNECT_STABLE_STREAM_MS) {
          retries = 0
        }
        if (!isFinalRefusal(frame) && retries < RETRY_DELAYS_MS.length) {
          timer = setTimeout(reopen, RETRY_DELAYS_MS[retries])
          retries += 1
        }
      }
    )
    closeStream = unsubscribe
    // A stream that ended inside `subscribe` had no handle to close yet.
    if (ended) {
      unsubscribe()
    }
  }
  const reopen = (): void => {
    clearTimeout(timer)
    timer = undefined
    open()
  }
  // Runs a waiting retry early; app resume must not renew a spent budget.
  const stopRevivalWatch = subscribeConnectionRevival(() => {
    if (timer !== undefined) {
      reopen()
    }
  })
  // A path switch or returned server is a new connection the caller may not see as a disconnect.
  const stopStateWatch = client.onStateChange((state) => {
    if (state === 'connected') {
      retries = 0
      if (down) {
        reopen()
      }
    }
  })
  open()
  return () => {
    stopped = true
    stopRevivalWatch()
    stopStateWatch()
    clearTimeout(timer)
    closeStream()
  }
}
