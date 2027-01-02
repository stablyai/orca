import {
  agentSessionReadInvalidArgument,
  isFinalAgentSessionReadRefusal
} from '../../../../../src/shared/agent-session/failures/structured-agent-session-read-refusal'
import { hostConnectionEpoch } from '../../../query/host-status-query'
import type { AgentSessionSubscribeEvent } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLiveSubscribe } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-live-read'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { askableRead } from '../../../query/askable-reads'
import {
  agentSessionReadFailureRefusal,
  callAgentSession
} from './mobile-structured-agent-session-rpc'
import {
  cachedHostSubscribeCapabilities,
  hostSubscribeCapabilities,
  previousHostSubscribeCapabilities,
  refuseHostSubscribeCapabilities,
  type HostSubscribeCapabilities
} from './mobile-structured-subscribe-capabilities'

function isSubscribeEvent(value: unknown): value is AgentSessionSubscribeEvent {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return false
  }
  const type = value.type
  return type === 'snapshot' || type === 'batch' || type === 'reset' || type === 'end'
}

// Subscribe after the hold settles (when a legacy host needs hold), even on refusal: older hosts can start on the next send, so their transcript must remain visible.
export function subscribeTranscriptAfterHold(
  client: RpcClient,
  held: Promise<unknown> | null,
  isEnded: () => boolean,
  onOpen?: (params: Parameters<StructuredAgentSessionLiveSubscribe>[0]) => void,
  onSubscribeError?: (error: unknown) => void
): StructuredAgentSessionLiveSubscribe {
  return async (params, onEvent, onError) => {
    onOpen?.(params)
    if (held !== null) {
      await held.catch(() => undefined)
    }
    if (isEnded()) {
      return { unsubscribe: () => {} }
    }
    let close = (): void => {}
    let answered = (): void => {}
    let startupFailure: unknown
    const receive = (raw: unknown): void => {
      answered()
      if (isEnded()) {
        return
      }
      if (typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'error') {
        // A stream's error frame carries the host's error, refusal and all, under `error`.
        const error = 'error' in raw && raw.error !== undefined ? raw.error : raw
        onSubscribeError?.(error)
        onError(error)
        return
      }
      if (isSubscribeEvent(raw)) {
        onEvent(raw)
      }
    }
    // A stream that never says anything counts as a late read, so the waiting chat offers Retry.
    const pending = askableRead(
      () =>
        new Promise<void>((resolve, reject) => {
          close()
          answered = resolve
          try {
            close = client.subscribe('agentSession.subscribe', params, receive)
          } catch (error) {
            onSubscribeError?.(error)
            startupFailure = error
            reject(error)
          }
        })
    )
    if (startupFailure !== undefined) {
      void pending.catch(() => undefined)
      throw startupFailure
    }
    void pending
    return {
      unsubscribe: () => {
        answered()
        close()
      }
    }
  }
}

/** Skip legacy no-op agentSession.hold/release when host advertises subscribe-installs-host.v1. */
export function startMobileTranscriptHold(
  client: RpcClient,
  sessionId: string,
  holderId: string,
  isEnded: () => boolean,
  restart?: () => void
): {
  onSubscribeError: (error: unknown) => void
  cached: HostSubscribeCapabilities | null
  capabilities: Promise<HostSubscribeCapabilities> | null
  held: Promise<unknown> | null
  release: () => void
} {
  const epoch = hostConnectionEpoch(client)
  const current = cachedHostSubscribeCapabilities(client)
  const cached = current ?? previousHostSubscribeCapabilities(client)
  const capabilities = current ? null : hostSubscribeCapabilities(client)
  let settled = false
  const active = () => !settled && !isEnded() && hostConnectionEpoch(client) === epoch
  if (cached && capabilities) {
    void capabilities.then(() => {
      const fresh = active() && cachedHostSubscribeCapabilities(client)
      if (!fresh) {
        return
      }
      if (
        fresh.subscribeInstallsHost !== cached.subscribeInstallsHost ||
        fresh.promptSuggestions !== cached.promptSuggestions ||
        fresh.liveTextViewer !== cached.liveTextViewer ||
        fresh.textAppend?.textAppend !== cached.textAppend?.textAppend ||
        fresh.textAppend?.toolOutputAppend !== cached.textAppend?.toolOutputAppend
      ) {
        settled = true
        restart?.()
      }
    })
  }
  let heldLegacy: Promise<unknown> | null = null
  let held: Promise<unknown> | null = null
  if (cached) {
    if (!cached.subscribeInstallsHost) {
      heldLegacy = callAgentSession(client, 'agentSession.hold', { sessionId, holderId })
      held = heldLegacy
    }
  } else {
    held = capabilities!.then((caps) => {
      if (!active() || caps.subscribeInstallsHost) {
        return undefined
      }
      heldLegacy = callAgentSession(client, 'agentSession.hold', { sessionId, holderId })
      return heldLegacy.catch(() => undefined)
    })
  }
  return {
    cached,
    capabilities,
    held,
    onSubscribeError: (error) => {
      if (!cached || current || !active()) {
        return
      }
      // agent_session_ownership_unknown is attach or close in progress, not a missing capability.
      // Only invalid_argument refuses the cache; refusing ownership unknown turns live text off
      // for the rest of this connection.
      if (isFinalAgentSessionReadRefusal(agentSessionReadFailureRefusal(error))) {
        settled = true
      } else if (agentSessionReadInvalidArgument(error)) {
        settled = true
        refuseHostSubscribeCapabilities(client)
        restart?.()
      }
    },
    release: () => {
      settled = true
      releaseHeldAgentSession(client, heldLegacy, sessionId, holderId)
    }
  }
}

function releaseHeldAgentSession(
  client: RpcClient,
  held: Promise<unknown> | null,
  sessionId: string,
  holderId: string
): void {
  if (held === null) {
    return
  }
  void held
    .then(() =>
      callAgentSession(client, 'agentSession.release', { sessionId, holderId }, undefined, {
        failWhenDisconnected: true
      }).catch(() => undefined)
    )
    .catch(() => undefined)
}
