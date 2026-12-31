import type { AgentSessionSubscribeEvent } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLiveSubscribe } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-live-read'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { askableRead } from '../../../query/askable-reads'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import {
  cachedHostSubscribeCapabilities,
  hostSubscribeCapabilities,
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
  onOpen?: (params: Parameters<StructuredAgentSessionLiveSubscribe>[0]) => void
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
    const listen = (raw: unknown): void => {
      answered()
      if (typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'error') {
        // A stream's error frame carries the host's error, refusal and all, under `error`.
        onError('error' in raw && raw.error !== undefined ? raw.error : raw)
        return
      }
      if (isSubscribeEvent(raw)) {
        onEvent(raw)
      }
    }
    // A stream that never says anything counts as a late read, so the waiting chat offers Retry.
    void askableRead(
      () =>
        new Promise<void>((resolve) => {
          close()
          answered = resolve
          close = client.subscribe('agentSession.subscribe', params, listen)
        })
    )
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
  isEnded: () => boolean
): {
  cached: HostSubscribeCapabilities | null
  capabilities: Promise<HostSubscribeCapabilities> | null
  held: Promise<unknown> | null
  release: () => void
} {
  const cached = cachedHostSubscribeCapabilities(client)
  const capabilities = cached ? null : hostSubscribeCapabilities(client)
  let heldLegacy: Promise<unknown> | null = null
  let held: Promise<unknown> | null = null
  if (cached) {
    if (!cached.subscribeInstallsHost) {
      heldLegacy = callAgentSession(client, 'agentSession.hold', { sessionId, holderId })
      held = heldLegacy
    }
  } else {
    held = capabilities!.then((caps) => {
      if (isEnded() || caps.subscribeInstallsHost) {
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
    release: () => releaseHeldAgentSession(client, heldLegacy, sessionId, holderId)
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
