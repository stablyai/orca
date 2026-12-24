import { randomUUID } from 'node:crypto'
import { abortWhenRendererGone } from '../../ipc/renderer-requests/renderer-lifetime-abort'
import {
  addFanoutListener,
  addFanoutListeners,
  type FanoutEventSource
} from '../../runtime/events/event-listener-fanout'

type Renderer = FanoutEventSource & { id: number }

export function isOwnerDocumentNavigation(
  details: unknown,
  inPlace: unknown,
  mainFrame: unknown
): boolean {
  if (
    details &&
    typeof details === 'object' &&
    'isMainFrame' in details &&
    'isSameDocument' in details
  ) {
    return details.isMainFrame === true && details.isSameDocument === false
  }
  return mainFrame === true && inPlace === false
}

function ownerLifetime(owner: Renderer) {
  const controller = new AbortController()
  const stop = addFanoutListeners(owner, ['destroyed', 'render-process-gone'], () =>
    controller.abort()
  )
  const stopNavigation = addFanoutListener(
    owner,
    'did-start-navigation',
    (event, _url, inPlace, mainFrame) => {
      if (isOwnerDocumentNavigation(event, inPlace, mainFrame)) {
        controller.abort()
      }
    }
  )
  return {
    signal: controller.signal,
    dispose: () => {
      stop()
      stopNavigation()
    }
  }
}
export type BufferedPdfDelivery = { state: 'active' | 'fallback' | 'cancelled' }

type Slot = {
  senderId: number
  turn: number
  handle: string | null
  ownerId: number | null
  claimed: boolean
  onRevoked: ((handle: string) => void) | null
  buffered: BufferedPdfDelivery | null
  expires: number
  senderLifetime: ReturnType<typeof abortWhenRendererGone>
  ownerLifetime: ReturnType<typeof abortWhenRendererGone> | null
  timer: ReturnType<typeof setTimeout>
}

export function createPdfPageOpenAuthority() {
  const senders = new Map<number, Slot>()
  const handles = new Map<string, Slot>()
  const releaseHandle = (slot: Slot, notify = true): void => {
    const handle = slot.handle
    const onRevoked = slot.onRevoked
    if (handle) {
      handles.delete(handle)
      slot.handle = null
    }
    slot.onRevoked = null
    slot.ownerLifetime?.dispose()
    slot.ownerLifetime = null
    slot.ownerId = null
    slot.claimed = false
    if (notify && handle) {
      onRevoked?.(handle)
    }
  }
  const drop = (slot: Slot, reason: 'gone' | 'cancelled' = 'cancelled'): void => {
    if (senders.get(slot.senderId) !== slot) {
      return
    }
    senders.delete(slot.senderId)
    if (slot.buffered && (reason === 'cancelled' || slot.buffered.state !== 'cancelled')) {
      slot.buffered.state = reason === 'gone' ? 'fallback' : 'cancelled'
    }
    releaseHandle(slot)
    clearTimeout(slot.timer)
    slot.senderLifetime.dispose()
  }
  const replace = (sender: Renderer, turn: number): Slot => {
    const old = senders.get(sender.id)
    if (old) {
      drop(old)
    }
    const senderLifetime = abortWhenRendererGone(sender)
    const slot: Slot = {
      senderId: sender.id,
      turn,
      handle: null,
      ownerId: null,
      claimed: false,
      onRevoked: null,
      buffered: null,
      expires: Date.now() + 30_000,
      senderLifetime,
      ownerLifetime: null,
      timer: setTimeout(() => {
        if (slot.buffered && slot.buffered.state === 'active') {
          slot.buffered.state = 'fallback'
        }
        releaseHandle(slot)
      }, 30_000)
    }
    senders.set(sender.id, slot)
    senderLifetime.signal.addEventListener('abort', () => drop(slot, 'gone'), { once: true })
    return slot
  }
  const active = (handle: string): boolean => {
    const slot = handles.get(handle)
    if (!slot) {
      return false
    }
    if (Date.now() >= slot.expires) {
      if (slot.buffered && slot.buffered.state === 'active') {
        slot.buffered.state = 'fallback'
      }
      releaseHandle(slot)
      return false
    }
    return true
  }
  return {
    begin: (sender: Renderer, turn: number): string | null => {
      const old = senders.get(sender.id)
      if (!Number.isSafeInteger(turn) || turn < 1 || (old && turn <= old.turn)) {
        return null
      }
      const slot = replace(sender, turn)
      const handle = randomUUID()
      slot.handle = handle
      handles.set(handle, slot)
      return handle
    },
    bind: (handle: string, owner: Renderer, onRevoked?: (handle: string) => void): boolean => {
      if (!active(handle)) {
        return false
      }
      const slot = handles.get(handle)
      if (!slot || slot.ownerId !== null) {
        return false
      }
      slot.ownerId = owner.id
      slot.onRevoked = onRevoked ?? null
      slot.ownerLifetime = ownerLifetime(owner)
      slot.ownerLifetime.signal.addEventListener('abort', () => releaseHandle(slot), { once: true })
      return true
    },
    active,
    buffer: (handle: string): { delivery: BufferedPdfDelivery; dispose: () => void } | null => {
      if (!active(handle)) {
        return null
      }
      const slot = handles.get(handle)
      if (!slot) {
        return null
      }
      const delivery: BufferedPdfDelivery = { state: 'active' }
      slot.buffered = delivery
      return {
        delivery,
        dispose: () => {
          if (slot.buffered === delivery) {
            slot.buffered = null
          }
        }
      }
    },
    sourceTurn: (handle: string, owner: Renderer): number | undefined => {
      const slot = handles.get(handle)
      return active(handle) && slot?.senderId === owner.id ? slot.turn : undefined
    },
    invalidateOwner: (handle: string): void => {
      const slot = handles.get(handle)
      if (slot) {
        if (slot.buffered?.state === 'active') {
          slot.buffered.state = 'fallback'
        }
        releaseHandle(slot)
      }
    },
    retire: (handle: string): void => {
      const slot = handles.get(handle)
      if (slot) {
        releaseHandle(slot)
      }
    },
    cancel: (sender: Renderer, turn: number): void => {
      if (!Number.isSafeInteger(turn) || turn < 1) {
        return
      }
      const slot = senders.get(sender.id)
      if (slot && turn < slot.turn) {
        return
      }
      if (slot && turn === slot.turn) {
        if (slot.buffered) {
          slot.buffered.state = 'cancelled'
        }
        releaseHandle(slot)
      } else {
        replace(sender, turn)
      }
    },
    claim: (owner: Renderer, handle: string): boolean => {
      const slot = handles.get(handle)
      if (!active(handle) || !slot || slot.ownerId !== owner.id || slot.claimed) {
        return false
      }
      slot.claimed = true
      return true
    },
    unclaim: (owner: Renderer, handle: string): void => {
      const slot = handles.get(handle)
      if (active(handle) && slot && slot.ownerId === owner.id) {
        slot.claimed = false
      }
    },
    finish: (owner: Renderer, handle: string): void => {
      const slot = handles.get(handle)
      if (active(handle) && slot && slot.ownerId === owner.id && slot.claimed) {
        releaseHandle(slot, false)
      }
    },
    reset: (): void => {
      for (const slot of senders.values()) {
        drop(slot)
      }
    }
  }
}
