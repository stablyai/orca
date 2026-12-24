import { randomUUID } from 'node:crypto'
import { abortWhenRendererGone } from '../../ipc/renderer-requests/renderer-lifetime-abort'
import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'

type Renderer = FanoutEventSource & { id: number }
type Slot = {
  senderId: number
  turn: number
  handle: string | null
  ownerId: number | null
  expires: number
  senderLifetime: ReturnType<typeof abortWhenRendererGone>
  ownerLifetime: ReturnType<typeof abortWhenRendererGone> | null
  timer: ReturnType<typeof setTimeout>
}

export function createPdfPageOpenAuthority() {
  const senders = new Map<number, Slot>()
  const handles = new Map<string, Slot>()
  const releaseHandle = (slot: Slot): void => {
    if (slot.handle) {
      handles.delete(slot.handle)
      slot.handle = null
    }
    slot.ownerLifetime?.dispose()
    slot.ownerLifetime = null
    slot.ownerId = null
  }
  const drop = (slot: Slot): void => {
    if (senders.get(slot.senderId) !== slot) {
      return
    }
    senders.delete(slot.senderId)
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
      expires: Date.now() + 30_000,
      senderLifetime,
      ownerLifetime: null,
      timer: setTimeout(() => releaseHandle(slot), 30_000)
    }
    senders.set(sender.id, slot)
    senderLifetime.signal.addEventListener('abort', () => drop(slot), { once: true })
    return slot
  }
  const active = (handle: string): boolean => {
    const slot = handles.get(handle)
    if (!slot) {
      return false
    }
    if (Date.now() >= slot.expires) {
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
    bind: (handle: string, owner: Renderer): boolean => {
      if (!active(handle)) {
        return false
      }
      const slot = handles.get(handle)
      if (!slot || slot.ownerId !== null) {
        return false
      }
      slot.ownerId = owner.id
      slot.ownerLifetime = abortWhenRendererGone(owner)
      slot.ownerLifetime.signal.addEventListener('abort', () => releaseHandle(slot), { once: true })
      return true
    },
    active,
    cancel: (sender: Renderer, turn: number): void => {
      if (!Number.isSafeInteger(turn) || turn < 1) {
        return
      }
      const slot = senders.get(sender.id)
      if (slot && turn < slot.turn) {
        return
      }
      if (slot && turn === slot.turn) {
        releaseHandle(slot)
      } else {
        replace(sender, turn)
      }
    },
    claim: (owner: Renderer, handle: string): boolean => {
      const slot = handles.get(handle)
      if (!active(handle) || !slot || slot.ownerId !== owner.id) {
        return false
      }
      releaseHandle(slot)
      return true
    },
    reset: (): void => {
      for (const slot of senders.values()) {
        drop(slot)
      }
    }
  }
}
