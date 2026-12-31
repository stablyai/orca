import type { MobileSessionTab } from './mobile-session-tabs'

/** When to stop looking for a tab whose create call was lost with the connection, now that this is back. */
export function lostTabDeadline(sentAt: number): number {
  return Math.max(sentAt + 4_000, Date.now() + 1_000)
}

/** A tab the user asked for, shown at once and until the computer's own can take its place. */
export type PendingNewTab = {
  key: string
  type: 'terminal' | 'browser'
  title: string
  agentId: string | null
  /** The tab in front when it was asked for. */
  fromTabId: string | null
  /** The tabs open then, so the new one is counted once when it is listed early. */
  openTabIds: ReadonlySet<string>
}

/** Whether a tab of its kind has been listed since, so the count has it already. */
export function isPendingTabListed(
  pending: PendingNewTab,
  rows: readonly { tab: Pick<MobileSessionTab, 'id' | 'type'> }[]
): boolean {
  return rows.some(
    ({ tab }) =>
      !pending.openTabIds.has(tab.id) &&
      (pending.type === 'browser'
        ? tab.type === 'browser'
        : tab.type === 'terminal' || tab.type === 'agent-session')
  )
}

type SetPendingTab = (next: (shown: PendingNewTab | null) => PendingNewTab | null) => void

export function dropPendingTab(setPendingTab: SetPendingTab, key: string): void {
  setPendingTab((shown) => (shown?.key === key ? null : shown))
}
