import { useSyncExternalStore } from 'react'

// Sends in flight by key, so a control remounted into another slot stays locked until its send settles.
const heldSends = new Map<string, string>()
const HELD_LIMIT = 50
const listeners = new Set<() => void>()

/** Holds `key` with the control that sent, or releases it with null. */
export function holdSend(key: string, control: string | null): void {
  heldSends.delete(key)
  if (control !== null) {
    heldSends.set(key, control)
    if (heldSends.size > HELD_LIMIT) {
      heldSends.delete(heldSends.keys().next().value ?? '')
    }
  }
  for (const listener of listeners) {
    listener()
  }
}

/** Read at the tap, so a same-frame press sees a send another mount started. */
export function heldSendControl(key: string | undefined): string | null {
  return key === undefined ? null : (heldSends.get(key) ?? null)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Which control's send is in flight under `key`, from any mount; null when none or no key. */
export function useHeldSend(key: string | undefined): string | null {
  return useSyncExternalStore(subscribe, () => heldSendControl(key))
}
