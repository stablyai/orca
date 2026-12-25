// One order for a host's tab picks and every other change of a shown tab.
let sequence = 0

export function takeHostPickTicket(): number {
  return ++sequence
}

export class HostTabPickOrder {
  private readonly latestPicks = new Map<string, number>()
  private readonly shownTabChanges = new Map<string, number>()
  private creditedTicket: number | null = null

  record(worktreeId: string, ticket: number): void {
    this.latestPicks.set(worktreeId, Math.max(ticket, this.latestPicks.get(worktreeId) ?? 0))
  }

  isLatest(worktreeId: string, ticket: number): boolean {
    return this.latestPicks.get(worktreeId) === ticket
  }

  /** Whether nothing newer than this pick moved the host off `tabId`. */
  stands(worktreeId: string, ticket: number, shownTabId: string | null, tabId: string): boolean {
    return (
      this.isLatest(worktreeId, ticket) &&
      (shownTabId === tabId || (this.shownTabChanges.get(worktreeId) ?? 0) <= ticket)
    )
  }

  /** Credits shown-tab changes made by `store` to that pick, so they cancel no later one. */
  credit(ticket: number, store: () => void): void {
    this.creditedTicket = ticket
    try {
      store()
    } finally {
      this.creditedTicket = null
    }
  }

  noteShownTabChange(worktreeId: string): void {
    const cause = this.creditedTicket ?? takeHostPickTicket()
    this.shownTabChanges.set(worktreeId, Math.max(cause, this.shownTabChanges.get(worktreeId) ?? 0))
  }
}
