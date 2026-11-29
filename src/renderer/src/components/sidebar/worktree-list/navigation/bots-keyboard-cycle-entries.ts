import { useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A Bots section row the Previous/Next workspace shortcut can land on: a bot's home. */
export type BotsKeyboardCycleEntry = {
  /** The home's sidebar id, `folder:<id>`, as the active workspace names it. */
  worktreeId: string
  executionHostId: ExecutionHostId
  /** Opens the row as a click on it does. False when its home can't open yet. */
  open: () => boolean
}

const NO_ENTRIES: readonly BotsKeyboardCycleEntry[] = []

let published: { owner: symbol; entries: readonly BotsKeyboardCycleEntry[] } | null = null

/** The mounted Bots section's rows, in order; none while its list is folded or searching. Read at key press. */
export function publishBotsKeyboardCycleEntries(
  owner: symbol,
  entries: readonly BotsKeyboardCycleEntry[]
): void {
  published = { owner, entries }
}

/** Only the publisher clears, so a remounting section can't wipe its successor's rows. */
export function clearBotsKeyboardCycleEntries(owner: symbol): void {
  if (published?.owner === owner) {
    published = null
  }
}

export function readBotsKeyboardCycleEntries(): readonly BotsKeyboardCycleEntry[] {
  return published?.entries ?? NO_ENTRIES
}

/** Whether the Bots section is in the sidebar, so a kept Projects fold applies. */
export function readBotsSectionShown(): boolean {
  return published !== null
}

/** A held Previous/Next key's preview, from the workspace it started on, for the Bots rows' highlight. */
export type SidebarKeyboardPreview = {
  worktreeId: string
  executionHostId: ExecutionHostId
  fromWorktreeId: string | null
}

let keyboardPreview: SidebarKeyboardPreview | null = null
const previewListeners = new Set<() => void>()

export function setSidebarKeyboardPreview(next: SidebarKeyboardPreview | null): void {
  if (keyboardPreview === next) {
    return
  }
  keyboardPreview = next
  previewListeners.forEach((listener) => listener())
}

function subscribePreview(listener: () => void): () => void {
  previewListeners.add(listener)
  return () => previewListeners.delete(listener)
}

const readPreview = (): SidebarKeyboardPreview | null => keyboardPreview

export function useSidebarKeyboardPreview(): SidebarKeyboardPreview | null {
  return useSyncExternalStore(subscribePreview, readPreview, readPreview)
}
