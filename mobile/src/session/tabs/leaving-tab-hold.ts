import { hostSnapshotAffirmsWorktreeContents } from '../../../../src/shared/remote-runtime/session-graph/host-session-snapshot-authority'

// Past the longest a computer takes to close a tab, so a lost answer can't keep a closed one on screen.
const LONGEST_HOLD_MS = 35_000

type TabList = {
  tabs: readonly { id: string }[]
  publicationEpoch?: string
  snapshotVersion: number
}

/** The newest list that came without the tab. `streamed`: it, or one it replaced, was a stream update. */
type Owed = { list: TabList; streamed: boolean; apply: (streamed: boolean) => void }

type Hold = { tabId: string; timer: ReturnType<typeof setTimeout>; owed: Owed | null }
// By workspace: another one's session never lists the tab.
const holds = new Map<string, Hold>()

export const leavingTabScope = (hostId: string, worktreeId: string): string =>
  `${hostId}\0${worktreeId}`

/** Keeps a tab on screen while its thread is put away: its computer closes it before it answers, and the
 *  session is about to go back rather than on to the next tab. */
export function holdLeavingTab(scope: string, tabId: string): void {
  // One put away right after another still owes the list the first one held back.
  const owed = holds.get(scope)?.owed ?? null
  clearTimeout(holds.get(scope)?.timer)
  const timer = setTimeout(() => releaseLeavingTab(scope, tabId), LONGEST_HOLD_MS)
  holds.set(scope, { tabId, owed, timer })
}

/** The session stays, so it catches up with the tabs; a hold on another tab since is left alone. */
export function releaseLeavingTab(scope: string, tabId: string | undefined): void {
  const hold = holds.get(scope)
  if (hold && hold.tabId === tabId) {
    dropLeavingTabHold(scope)
    hold.owed?.apply(hold.owed.streamed)
  }
}

export function dropLeavingTabHold(scope: string): void {
  clearTimeout(holds.get(scope)?.timer)
  holds.delete(scope)
}

/** After going back: longer than the screen takes to slide away, and letting go of the hold ends this. */
export function catchUpIfStillHere(scope: string): void {
  const hold = holds.get(scope)
  if (hold) {
    clearTimeout(hold.timer)
    hold.timer = setTimeout(() => releaseLeavingTab(scope, hold.tabId), 1_000)
  }
}

/** As the snapshot gate orders them. A frame that proves nothing closed replaces no list that does. */
const supersedes = (next: TabList, last: TabList): boolean =>
  hostSnapshotAffirmsWorktreeContents(next) &&
  (next.publicationEpoch !== last.publicationEpoch || next.snapshotVersion >= last.snapshotVersion)

/** True when this list has to wait, as it drops the held tab. */
export function waitsForLeavingTab(
  scope: string,
  list: TabList,
  streamed: boolean,
  apply: Owed['apply']
): boolean {
  const hold = holds.get(scope)
  if (!hold) {
    return false
  }
  const waits = !list.tabs.some(({ id }) => id === hold.tabId)
  if (!hold.owed || supersedes(list, hold.owed.list)) {
    hold.owed = waits ? { list, streamed: streamed || hold.owed?.streamed === true, apply } : null
  }
  return waits
}
