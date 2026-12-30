import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  NativeChatApi,
  NativeChatAppendedMessages
} from '../../../../../../../preload/api/native-chat/native-chat-api'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import {
  parseRuntimeNativeChatReadSessionResult,
  parseRuntimeNativeChatTurnLifecycle,
  runtimeNativeChatReadError
} from './native-chat-runtime-contract'
import { translate } from '@/i18n/i18n'
import { subscribeBackendReady } from '@/runtime/hosts/wsl/wsl-distro-running-signal'

/** Match local IPC so session consumers can read local or runtime-owned transcripts. */
export type NativeChatSessionTransport = Pick<NativeChatApi, 'readSession' | 'subscribe'> & {
  /** Older pages read by row cursor; other routes keep the full reread and its existing depth limits. */
  pagesByCursor?: true
}

function runtimeTooOldMessage(): string {
  return translate(
    'components.native-chat.runtime.tooOld',
    'This remote runtime is too old to show agent chat history. Update the remote runtime to view it.'
  )
}

export const RUNTIME_NATIVE_CHAT_RECONNECT_MS = 2_000

/** Label only method/version blocks as update requirements; transient failures need generic copy (KTD-4). */
export function toRuntimeNativeChatErrorMessage(err: unknown): string {
  if (isMethodMissing(err, HOSTS_BEFORE.v1_4_105)) {
    return runtimeTooOldMessage()
  }
  if (isRuntimeCompatBlockError(err)) {
    return runtimeTooOldMessage()
  }
  return runtimeNativeChatReadError()
}

/** Web IPC already targets its paired runtime; preserve sync desktop and deferred web teardown forms. */
const localNativeChatTransport: NativeChatSessionTransport = {
  readSession: (agent, sessionId, limit, transcriptPath, options) =>
    window.api.nativeChat.readSession(agent, sessionId, limit, transcriptPath, options),
  subscribe: (args, onFrame) => window.api.nativeChat.subscribe(args, onFrame)
}

const desktopNativeChatTransport: NativeChatSessionTransport = {
  readSession: localNativeChatTransport.readSession,
  subscribe: (args, onFrame) => {
    let cancelled = false
    let generation = 0
    let stopCurrent: (() => void) | null = null

    const open = (reopen: boolean): void => {
      const active = ++generation
      stopCurrent?.()
      stopCurrent = null
      const nextArgs = reopen
        ? { ...args, subscriptionId: `${args.subscriptionId}:r${active - 1}`, wakeWslDistro: false }
        : args
      const stop = window.api.nativeChat.subscribe(nextArgs, (frame) => {
        if (!cancelled && active === generation) {
          onFrame(frame)
        }
      })
      if (cancelled || active !== generation) {
        stop()
        return
      }
      stopCurrent = stop
    }

    open(false)
    const stopReady = subscribeBackendReady(() => {
      if (!cancelled) {
        open(true)
      }
    })

    return () => {
      if (cancelled) {
        return
      }
      cancelled = true
      stopReady()
      stopCurrent?.()
      stopCurrent = null
    }
  },
  pagesByCursor: true
}

function createRuntimeNativeChatTransport(environmentId: string): NativeChatSessionTransport {
  const target: RuntimeClientTarget = { kind: 'environment', environmentId }

  return {
    readSession: async (agent, sessionId, limit, transcriptPath, options) => {
      try {
        const result = await callRuntimeRpc<unknown>(
          target,
          'nativeChat.readSession',
          {
            agent,
            sessionId,
            limit,
            transcriptPath,
            beforeSource: options?.beforeSource,
            capabilities: { transcriptSourceOrder: 1, transcriptContinuation: 1 }
          },
          { timeoutMs: 15_000 }
        )
        return parseRuntimeNativeChatReadSessionResult(result)
      } catch (err) {
        return { error: toRuntimeNativeChatErrorMessage(err) }
      }
    },
    subscribe: (args, onFrame) => {
      const { subscriptionId, agent, sessionId, transcriptPath, limit } = args
      let cancelled = false
      let receivedInitial = false
      let handleUnsubscribe: (() => void) | null = null
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null
      let activeAttempt = 0
      let reconnectPendingAttempt: number | null = null

      // Reconnect established streams after drops; merge replay by id. Initial failures surface once instead of retrying.
      const scheduleReconnect = (attempt: number): void => {
        if (attempt !== activeAttempt) {
          return
        }
        handleUnsubscribe = null
        reconnectPendingAttempt = attempt
        if (cancelled || reconnectTimer) {
          return
        }
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          reconnectPendingAttempt = null
          if (!cancelled) {
            openStream()
          }
        }, RUNTIME_NATIVE_CHAT_RECONNECT_MS)
      }

      const openStream = (): void => {
        const attempt = ++activeAttempt
        void window.api.runtimeEnvironments
          .subscribe(
            {
              selector: environmentId,
              method: 'nativeChat.subscribe',
              params: {
                subscriptionId,
                agent,
                sessionId,
                transcriptPath,
                limit,
                capabilities: {
                  transcriptPending: 1,
                  transcriptSourceOrder: 1,
                  transcriptContinuation: 1
                }
              },
              timeoutMs: 15_000
            },
            {
              onResponse: (response) => {
                if (cancelled || attempt !== activeAttempt) {
                  return
                }
                if (response.ok === false) {
                  if (!receivedInitial) {
                    receivedInitial = true
                    onFrame({
                      type: 'snapshot',
                      messages: [],
                      hasMore: false,
                      error: toRuntimeNativeChatErrorMessage(new RuntimeRpcCallError(response))
                    })
                  } else {
                    handleUnsubscribe?.()
                    scheduleReconnect(attempt)
                  }
                  return
                }
                const frame = response.result as {
                  type?: string
                  messages?: NativeChatAppendedMessages
                  hasMore?: boolean
                  error?: string
                  lifecycle?: unknown
                  pending?: boolean
                }
                const lifecycle = parseRuntimeNativeChatTurnLifecycle(frame?.lifecycle)
                // Pending frames stop the spinner without claiming a settled initial transcript.
                const pending = frame?.pending === true
                if (
                  (frame?.type === 'appended' ||
                    frame?.type === 'snapshot' ||
                    frame?.type === 'replacement') &&
                  Array.isArray(frame.messages)
                ) {
                  if (!receivedInitial) {
                    if (!pending) {
                      receivedInitial = true
                    }
                    onFrame({
                      type: 'snapshot',
                      messages: frame.messages,
                      hasMore: frame.hasMore ?? frame.messages.length >= (limit ?? 300),
                      ...(frame.error ? { error: frame.error } : {}),
                      ...(lifecycle ? { lifecycle } : {}),
                      ...(pending ? { pending: true } : {})
                    })
                  } else if (frame.type === 'snapshot') {
                    onFrame({
                      type: 'snapshot',
                      messages: frame.messages,
                      hasMore: frame.hasMore ?? false,
                      ...(frame.error ? { error: frame.error } : {}),
                      ...(lifecycle ? { lifecycle } : {}),
                      ...(pending ? { pending: true } : {})
                    })
                  } else {
                    onFrame(
                      frame.type === 'replacement'
                        ? {
                            type: 'replacement',
                            messages: frame.messages,
                            hasMore: frame.hasMore ?? false,
                            ...(lifecycle ? { lifecycle } : {})
                          }
                        : {
                            type: 'appended',
                            messages: frame.messages,
                            ...(lifecycle ? { lifecycle } : {})
                          }
                    )
                  }
                } else if (!receivedInitial) {
                  // Settle unrecognized successful payloads with an empty snapshot/error so loading cannot remain stuck.
                  receivedInitial = true
                  onFrame({
                    type: 'snapshot',
                    messages: [],
                    hasMore: false,
                    ...(frame?.error ? { error: frame.error } : {})
                  })
                }
              },
              // Teardown also closes the stream; cancelled prevents its reconnect.
              onError: () => scheduleReconnect(attempt),
              onClose: () => scheduleReconnect(attempt)
            }
          )
          .then((handle) => {
            // Stale reconnect handles must never replace or tear down the current stream.
            if (cancelled || attempt !== activeAttempt || reconnectPendingAttempt === attempt) {
              handle.unsubscribe()
              return
            }
            handleUnsubscribe = handle.unsubscribe
          })
          .catch((err: unknown) => {
            if (cancelled || attempt !== activeAttempt) {
              return
            }
            // Initial failures use the direct-read compatibility message.
            if (!receivedInitial) {
              receivedInitial = true
              onFrame({
                type: 'snapshot',
                messages: [],
                hasMore: false,
                error: toRuntimeNativeChatErrorMessage(err)
              })
              return
            }
            // Failed reconnects remain transient; retain backoff retries for live views.
            scheduleReconnect(attempt)
          })
      }

      openStream()

      // Socket closure reaps its watcher; an unsubscribe RPC would use the wrong connection cleanup key.
      return () => {
        cancelled = true
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        reconnectPendingAttempt = null
        handleUnsubscribe?.()
        handleUnsubscribe = null
      }
    }
  }
}

/** Only desktop runtime-owned panes need this adapter; web and local/SSH panes keep the IPC bridge. */
export function getNativeChatSessionTransport(
  runtimeEnvironmentId: string | null
): NativeChatSessionTransport {
  if (runtimeEnvironmentId && !isWebClientLocation()) {
    return createRuntimeNativeChatTransport(runtimeEnvironmentId)
  }
  // The web client's IPC is its paired runtime's RPC, which keeps that route's reread depth.
  return isWebClientLocation() ? localNativeChatTransport : desktopNativeChatTransport
}
