import { useSyncExternalStore } from 'react'

export type SidePanelParentCursorSnapshot = {
  epoch: string | null
  sequence: number
  turns: number
}

export type SidePanelSyncStatus =
  | { kind: 'idle' }
  | { kind: 'synced' }
  | { kind: 'behind'; newTurns: number }

export type SidePanelSessionEntry = {
  open: boolean
  sideSessionId: string | null
  syncedParent: SidePanelParentCursorSnapshot | null
  pendingQuote: string | null
}

const DEFAULT_WIDTH = 380
const MIN_WIDTH = 280
const MAX_WIDTH = 640

const CLOSED_ENTRY: SidePanelSessionEntry = {
  open: false,
  sideSessionId: null,
  syncedParent: null,
  pendingQuote: null
}

const entries = new Map<string, SidePanelSessionEntry>()
const listeners = new Set<() => void>()
let panelWidth = DEFAULT_WIDTH

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function clampSidePanelWidth(width: number): number {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)))
}

export function readSidePanelEntry(parentSessionId: string): SidePanelSessionEntry {
  return entries.get(parentSessionId) ?? CLOSED_ENTRY
}

export function updateSidePanelEntry(
  parentSessionId: string,
  updater: (current: SidePanelSessionEntry) => SidePanelSessionEntry
): SidePanelSessionEntry {
  const current = readSidePanelEntry(parentSessionId)
  const next = updater(current)
  if (
    next.open === current.open &&
    next.sideSessionId === current.sideSessionId &&
    next.syncedParent === current.syncedParent &&
    next.pendingQuote === current.pendingQuote
  ) {
    return current
  }
  entries.set(parentSessionId, next)
  notify()
  return next
}

export function setSidePanelWidth(width: number): void {
  const clamped = clampSidePanelWidth(width)
  if (clamped !== panelWidth) {
    panelWidth = clamped
    notify()
  }
}

export function useSidePanelEntry(parentSessionId: string): SidePanelSessionEntry {
  return useSyncExternalStore(
    subscribe,
    () => readSidePanelEntry(parentSessionId),
    () => CLOSED_ENTRY
  )
}

export function useSidePanelWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => panelWidth,
    () => DEFAULT_WIDTH
  )
}

/** Computes whether the side panel has caught up with the parent conversation's latest state. */
export function computeSidePanelSyncStatus(
  parent: SidePanelParentCursorSnapshot,
  syncedParent: SidePanelParentCursorSnapshot | null
): SidePanelSyncStatus {
  if (syncedParent === null) {
    return { kind: 'idle' }
  }
  if (parent.epoch !== null && syncedParent.epoch !== null && parent.epoch !== syncedParent.epoch) {
    return { kind: 'behind', newTurns: Math.max(1, parent.turns) }
  }
  if (parent.sequence <= syncedParent.sequence && parent.turns <= syncedParent.turns) {
    return { kind: 'synced' }
  }
  const deltaTurns = Math.max(0, parent.turns - syncedParent.turns)
  return { kind: 'behind', newTurns: deltaTurns }
}
