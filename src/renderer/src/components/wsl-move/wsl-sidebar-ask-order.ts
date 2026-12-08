// The WSL sidebar asks show one at a time, highest priority first: move prompt, Windows-drive runtime, removal notice.
import { useEffect, useSyncExternalStore } from 'react'

export const WSL_SIDEBAR_ASK_ORDER = ['wsl-move', 'wsl-drive-runtime', 'wsl-removal'] as const
export type WslSidebarAskId = (typeof WSL_SIDEBAR_ASK_ORDER)[number]

let wanting: ReadonlySet<WslSidebarAskId> = new Set()
const listeners = new Set<() => void>()

function setWanting(id: WslSidebarAskId, wants: boolean): void {
  if (wanting.has(id) === wants) {
    return
  }
  const next = new Set(wanting)
  if (wants) {
    next.add(id)
  } else {
    next.delete(id)
  }
  wanting = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether an ask ahead of `id` wants the slot. */
export function wslSidebarAskYields(
  id: WslSidebarAskId,
  current: ReadonlySet<WslSidebarAskId>
): boolean {
  return WSL_SIDEBAR_ASK_ORDER.slice(0, WSL_SIDEBAR_ASK_ORDER.indexOf(id)).some((ahead) =>
    current.has(ahead)
  )
}

/** Records whether `id` has a card to show; true when it may show it now. */
export function useWslSidebarAskTurn(id: WslSidebarAskId, wants: boolean): boolean {
  const current = useSyncExternalStore(subscribe, () => wanting)
  useEffect(() => {
    setWanting(id, wants)
    return () => setWanting(id, false)
  }, [id, wants])
  return wants && !wslSidebarAskYields(id, current)
}
