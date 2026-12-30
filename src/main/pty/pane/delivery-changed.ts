export type DeliveryChange = 'visible' | 'holder' | { paneKey: string }
type Listener = (change: DeliveryChange) => void
const listeners = new Set<Listener>()

export function onPtyDeliveryChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyPtyDeliveryChanged(change: DeliveryChange): void {
  for (const listener of listeners) {
    listener(change)
  }
}
