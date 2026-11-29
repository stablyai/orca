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

/** The Bots section lists these rows, in order, while its list shows; read at key press. */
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
