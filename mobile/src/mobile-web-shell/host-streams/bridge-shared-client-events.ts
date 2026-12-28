import type { BrowserScreencastFrame } from '../../browser/screencast/browser-screencast-protocol'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcEnvelopeFields } from '../../transport/rpc/rpc-envelope-fields'
import {
  directPairingIdentities,
  subscribeDirectPairingInstallations
} from '../../host-descriptors/direct-pairing-installations'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../transport/connection/shared-client-events'

function directPairingsKey(hostId: string): string {
  return directPairingIdentities(hostId)
    .map(
      (p) =>
        `${p.installationId}\u0001${p.runtimeId ?? ''}\u0001${(p.staleRuntimeIds ?? []).join('\u0002')}`
    )
    .toSorted()
    .join('\0')
}

export function openBridgeHostSubscription(args: {
  id: string
  hostId?: string
  canRefreshDirectPairings?: () => boolean
  method: string
  params: unknown
  client: RpcClient
  isOpen: () => boolean
  deliver: (payload: unknown) => void
  onBinaryFrame?: (frame: BrowserScreencastFrame) => void
  envelope?: RpcEnvelopeFields
  holdReplay?: (id: string, resend: () => void) => boolean
}): () => void {
  const {
    id,
    hostId,
    canRefreshDirectPairings,
    method,
    params,
    client,
    isOpen,
    deliver,
    onBinaryFrame,
    envelope,
    holdReplay
  } = args
  if (
    method === 'runtime.clientEvents.subscribe' &&
    (params === null || params === undefined) &&
    onBinaryFrame === undefined &&
    envelope === undefined
  ) {
    return subscribeBridgeSharedClientEvents({
      id,
      hostId,
      canRefreshDirectPairings,
      client,
      isOpen,
      deliver,
      holdReplay
    })
  }
  return client.subscribe(
    method,
    params,
    deliver,
    onBinaryFrame === undefined && envelope === undefined && holdReplay === undefined
      ? undefined
      : {
          onBinaryFrame,
          envelope,
          holdReplay: holdReplay && ((resend) => holdReplay(id, resend))
        }
  )
}

// Strip host-local shared-stream annotations so the page's own shared-client-events tracks joined/replayed itself.
function toPageClientEvent(event: SharedClientEvent): unknown {
  if (event.type !== 'ready') {
    return event
  }
  if ('joined' in event) {
    return { type: 'ready' }
  }
  if ('replayed' in event) {
    const { replayed: _replayed, ...wireReady } = event
    return wireReady
  }
  return event
}

// Share the native host's single runtime.clientEvents wire stream while matching per-stream holdReplay and terminal end/error semantics.
export function subscribeBridgeSharedClientEvents(args: {
  id: string
  hostId?: string
  canRefreshDirectPairings?: () => boolean
  client: RpcClient
  isOpen: () => boolean
  deliver: (payload: unknown) => void
  holdReplay?: (id: string, resend: () => void) => boolean
}): () => void {
  const { id, hostId, canRefreshDirectPairings, client, isOpen, deliver, holdReplay } = args
  let finished = false
  let held = false
  let sawLiveWhileHeld = false
  let heldReadyPayload: unknown = null
  let heldTerminalEvent: SharedClientEvent | null = null
  let stopShared: (() => void) | null = null
  let stopPairings: (() => void) | null = null

  const finish = (): void => {
    if (finished) {
      return
    }
    finished = true
    held = false
    sawLiveWhileHeld = false
    heldReadyPayload = null
    heldTerminalEvent = null
    const stop = stopShared
    stopShared = null
    stop?.()
    const stopPairingWatch = stopPairings
    stopPairings = null
    stopPairingWatch?.()
  }

  const recordHeldEvent = (event: SharedClientEvent, terminal: boolean): void => {
    if (terminal) {
      sawLiveWhileHeld = false
      heldReadyPayload = null
      heldTerminalEvent = event
    } else if (event.type === 'ready') {
      sawLiveWhileHeld = true
      heldReadyPayload = toPageClientEvent(event)
      heldTerminalEvent = null
    } else {
      // Later live events may invalidate a held ready snapshot, so collapse back to bare ready.
      sawLiveWhileHeld = true
      heldReadyPayload = { type: 'ready' }
      heldTerminalEvent = null
    }
  }

  const release = (): void => {
    if (finished || !held || !isOpen()) {
      return
    }
    held = false
    if (sawLiveWhileHeld) {
      const readyPayload = heldReadyPayload ?? { type: 'ready' }
      sawLiveWhileHeld = false
      heldReadyPayload = null
      heldTerminalEvent = null
      deliver(readyPayload)
    } else if (heldTerminalEvent !== null) {
      const terminalEvent = heldTerminalEvent
      finish()
      deliver(terminalEvent)
    }
  }

  const forwardEvent = (event: SharedClientEvent): void => {
    if (finished || !isOpen()) {
      return
    }
    const terminal = event.type === 'end' || event.type === 'error'
    if (held) {
      recordHeldEvent(event, terminal)
      return
    }
    if (holdReplay?.(id, release)) {
      held = true
      recordHeldEvent(event, terminal)
      return
    }
    if (terminal) {
      finish()
    }
    deliver(toPageClientEvent(event))
  }

  const stop = subscribeSharedClientEvents(client, forwardEvent)

  if (finished) {
    stop()
    return () => undefined
  }
  stopShared = stop
  if (hostId !== undefined) {
    let lastKey = directPairingsKey(hostId)
    stopPairings = subscribeDirectPairingInstallations(() => {
      // Fail closed for pages that have not opted into per-relay runtime identities.
      if (canRefreshDirectPairings?.() !== true) {
        return
      }
      const nextKey = directPairingsKey(hostId)
      if (nextKey === lastKey) {
        return
      }
      lastKey = nextKey
      // Never let a local invalidation overwrite a pending terminal frame while held.
      if (held && heldTerminalEvent !== null) {
        return
      }
      forwardEvent({ type: 'relayHostsChanged' })
    })
  }
  return finish
}
