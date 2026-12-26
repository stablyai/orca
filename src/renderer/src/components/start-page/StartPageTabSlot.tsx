import { useSyncExternalStore } from 'react'

let slot: HTMLElement | null = null
const listeners = new Set<() => void>()

function setSlot(node: HTMLElement | null): void {
  slot = node
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Where the strip under the page keeps its place; the page draws its tab there. */
export function useStartPageTabSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => slot)
}

export function StartPageTabSlot(): React.JSX.Element {
  return <div ref={setSlot} data-start-page-tab-slot="" className="contents" />
}
