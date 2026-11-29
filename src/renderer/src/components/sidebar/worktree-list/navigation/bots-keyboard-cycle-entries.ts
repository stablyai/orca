import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A Bots section row the Previous/Next workspace shortcut can land on: a bot's home or a worker line. */
export type BotsKeyboardCycleEntry = {
  /** The row's sidebar id (`folder:<id>` for a home), as the active workspace names it. */
  worktreeId: string
  executionHostId: ExecutionHostId
  /** Opens the row as a click on it does. False when it can't open yet. */
  open: () => boolean
  /** Scrolls the Bots list to the row, mounting it first if the list is virtualized past it. */
  reveal: () => void
}

const NO_ENTRIES: readonly BotsKeyboardCycleEntry[] = []

let published: { owner: symbol; read: () => readonly BotsKeyboardCycleEntry[] } | null = null

/** The mounted Bots section's rows on screen, in order, read at key press: worker lines mount and
 *  unmount with folds, chats and paging, so a snapshot taken at render would go stale. */
export function publishBotsKeyboardCycleEntries(
  owner: symbol,
  read: () => readonly BotsKeyboardCycleEntry[]
): void {
  published = { owner, read }
}

/** Only the publisher clears, so a remounting section can't wipe its successor's rows. */
export function clearBotsKeyboardCycleEntries(owner: symbol): void {
  if (published?.owner === owner) {
    published = null
  }
}

export function readBotsKeyboardCycleEntries(): readonly BotsKeyboardCycleEntry[] {
  return published?.read() ?? NO_ENTRIES
}
