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

type SetPendingTab = (next: (shown: PendingNewTab | null) => PendingNewTab | null) => void

export function dropPendingTab(setPendingTab: SetPendingTab, key: string): void {
  setPendingTab((shown) => (shown?.key === key ? null : shown))
}
