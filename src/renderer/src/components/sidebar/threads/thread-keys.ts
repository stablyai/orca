import type { SavedThread } from './thread-record'

/** The final key may have to wait for a save made before a tab moved or learned its provider. */
export function settledThreadKey({
  host,
  workspace,
  agent,
  provider,
  chat,
  pane,
  tabOnly,
  boundPane
}: Pick<
  SavedThread,
  'host' | 'workspace' | 'agent' | 'provider' | 'chat' | 'pane' | 'tabOnly' | 'boundPane'
>): string {
  return JSON.stringify([
    host,
    workspace,
    ...(chat ? ['chat', chat] : ['terminal', agent, provider ?? pane]),
    ...(tabOnly && boundPane && pane.startsWith('shell-') ? [boundPane] : [])
  ])
}

function keyedToWorkspace(row: SavedThread, workspace: string): boolean {
  return row.key.startsWith(`[${JSON.stringify(row.host)},${JSON.stringify(workspace)},`)
}

/** The record an open pane had in the workspace its tab was moved from: pane IDs are never reused. */
export function movedRecordLookup(
  saved: ReadonlyMap<string, SavedThread>,
  recent: ReadonlyMap<string, SavedThread>
): (row: SavedThread) => SavedThread | undefined {
  let byPane: Map<string, SavedThread[]> | undefined
  return (row) => {
    byPane ??= Map.groupBy(new Map([...saved, ...recent]).values(), ({ pane }) => pane)
    return byPane
      .get(row.pane)
      ?.findLast(
        (old) =>
          old.host === row.host &&
          old.agent === row.agent &&
          (!old.provider || !row.provider || old.provider === row.provider) &&
          !keyedToWorkspace(old, row.workspace)
      )
  }
}

const paneTabId = ({ pane }: SavedThread): string =>
  pane.startsWith('shell-') || pane.startsWith('launch-')
    ? pane.slice(pane.indexOf('-') + 1)
    : pane.slice(0, pane.lastIndexOf(':'))

/** Records of tabs sent to a workspace another window shows, by the key each had here. */
export function sentRecords(
  saved: ReadonlyMap<string, SavedThread>,
  recent: ReadonlyMap<string, SavedThread>,
  sentTabs: ReadonlyMap<string, string>
): Map<string, SavedThread> {
  const records = new Map<string, SavedThread>()
  for (const row of sentTabs.size > 0 ? new Map([...saved, ...recent]).values() : []) {
    const workspace = sentTabs.get(paneTabId(row))
    if (workspace !== undefined && !keyedToWorkspace(row, workspace)) {
      const moved = { ...row, workspace }
      records.set(row.key, { ...moved, key: settledThreadKey(moved) })
    }
  }
  return records
}
