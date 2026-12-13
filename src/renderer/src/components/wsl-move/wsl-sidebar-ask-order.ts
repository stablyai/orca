// One WSL sidebar card at a time, by priority: move prompt, Windows-drive runtime ask, removal notice.
// API: render a card only when useWslSidebarAskTurn(id, hasCard); useHoldWslSidebarAsk(id, reviewOpen) keeps its slot.
import { useEffect, useSyncExternalStore } from 'react'

export const WSL_SIDEBAR_ASK_ORDER = ['wsl-move', 'wsl-drive-runtime', 'wsl-removal'] as const
export type WslSidebarAskId = (typeof WSL_SIDEBAR_ASK_ORDER)[number]

type AskSlotState = { wanting: ReadonlySet<WslSidebarAskId>; holder: WslSidebarAskId | null }

let state: AskSlotState = { wanting: new Set(), holder: null }
const listeners = new Set<() => void>()

function publish(next: AskSlotState): void {
  state = next
  listeners.forEach((listener) => listener())
}

function setWanting(id: WslSidebarAskId, wants: boolean): void {
  if (state.wanting.has(id) === wants) {
    return
  }
  const wanting = new Set(state.wanting)
  if (wants) {
    wanting.add(id)
  } else {
    wanting.delete(id)
  }
  publish({ ...state, wanting })
}

function setHolding(id: WslSidebarAskId, holding: boolean): void {
  if (holding && state.holder === null) {
    publish({ ...state, holder: id })
  } else if (!holding && state.holder === id) {
    publish({ ...state, holder: null })
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether `id` may show now: the card holding the slot keeps it, else the highest-priority card that wants it. */
export function wslSidebarAskMayShow(id: WslSidebarAskId, current: AskSlotState): boolean {
  if (current.holder !== null) {
    return current.holder === id
  }
  return !WSL_SIDEBAR_ASK_ORDER.slice(0, WSL_SIDEBAR_ASK_ORDER.indexOf(id)).some((ahead) =>
    current.wanting.has(ahead)
  )
}

/** Records whether `id` has a card to show; true when it may show it now. */
export function useWslSidebarAskTurn(id: WslSidebarAskId, wants: boolean): boolean {
  const current = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    setWanting(id, wants)
    return () => setWanting(id, false)
  }, [id, wants])
  return wants && wslSidebarAskMayShow(id, current)
}

/** While true, no other card takes the slot from `id`, so an open review isn't unmounted under the user. */
export function useHoldWslSidebarAsk(id: WslSidebarAskId, holding: boolean): void {
  useEffect(() => {
    setHolding(id, holding)
    return () => setHolding(id, false)
  }, [id, holding])
}
