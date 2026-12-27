import type { BrowserScreencastFrame } from '../../browser/screencast/browser-screencast-protocol'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcEnvelopeFields } from '../../transport/rpc/rpc-envelope-fields'
import {
  directPairingInstallationIds,
  readDirectPairingInstallations,
  subscribeDirectPairingInstallations
} from '../../host-descriptors/direct-pairing-installations'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../transport/connection/shared-client-events'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'

function directPairingIds(hostId: string): string[] {
  return directPairingInstallationIds(hostId).toSorted()
}

// Guard against triggering an early relay-list refresh that would hide a distinct-runtimeId clone
// until relay-hosts-feed itself tracks runtimeId (same installationId, different live runtimeId).
function hasDistinctClone(client: RpcClient, installationId: string): boolean {
  const matching = [...readDirectPairingInstallations().values()].filter(
    (pairing) => pairing.installationId === installationId
  )
  const runtimeIds = new Set(matching.flatMap((p) => (p.runtimeId ? [p.runtimeId] : [])))
  if (runtimeIds.size > 1) {
    return true
  }
  const relayed = relayHostsFeed(client).getAllSnapshot()
  if (!relayed) {
    return false
  }
  return relayed.some((host) => {
    const hostRuntimeId = host.runtimeId
    if (host.installationId !== installationId || hostRuntimeId === undefined) {
      return false
    }
    return !matching.some(
      (pairing) =>
        pairing.runtimeId === undefined ||
        pairing.runtimeId === hostRuntimeId ||
        (pairing.staleRuntimeIds?.has(hostRuntimeId) ?? false)
    )
  })
}

export function openBridgeHostSubscription(args: {
  id: string
  hostId?: string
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
    return subscribeBridgeSharedClientEvents({ id, hostId, client, isOpen, deliver, holdReplay })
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
  client: RpcClient
  isOpen: () => boolean
  deliver: (payload: unknown) => void
  holdReplay?: (id: string, resend: () => void) => boolean
}): () => void {
  const { id, hostId, client, isOpen, deliver, holdReplay } = args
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
    const initialIds = directPairingIds(hostId)
    let lastKey = initialIds.join('\0')
    let lastSet = new Set(initialIds)
    stopPairings = subscribeDirectPairingInstallations(() => {
      const nextIds = directPairingIds(hostId)
      const nextKey = nextIds.join('\0')
      if (nextKey === lastKey) {
        return
      }
      const nextSet = new Set(nextIds)
      const addedIds = nextIds.filter((entry) => !lastSet.has(entry))
      const removedIds = [...lastSet].filter((entry) => !nextSet.has(entry))
      lastKey = nextKey
      lastSet = nextSet
      // Never let a local invalidation overwrite a pending terminal frame while held.
      if (held && heldTerminalEvent !== null) {
        return
      }
      if (removedIds.length === 0 && addedIds.some((entry) => hasDistinctClone(client, entry))) {
        return
      }
      forwardEvent({ type: 'relayHostsChanged' })
    })
  }
  return finish
}
