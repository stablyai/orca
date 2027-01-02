import type { SavedThread, useThreadHistory } from './thread-history'

type History = ReturnType<typeof useThreadHistory>
type RemovalHistory = Pick<History, 'ready' | 'canEdit' | 'reopened' | 'replace'> & {
  closed: { records: Pick<History['closed']['records'], 'get'> }
  openRecords: Pick<History['openRecords'], 'has'>
}

export function prepareMissingThreadRemoval(
  row: SavedThread,
  getHistory: () => RemovalHistory | undefined
) {
  function current() {
    const history = getHistory()
    // Closed rows are immutable. Even a new turn under the same provider key replaces the snapshot.
    return history?.ready &&
      !row.pendingClose &&
      !row.deleted &&
      history.closed.records.get(`history:${row.key}`) === row &&
      !history.openRecords.has(row.pane) &&
      !history.reopened(row) &&
      history.canEdit(row.key)
      ? history
      : undefined
  }
  if (!current()) {
    return
  }
  return async (confirm: () => Promise<boolean>) => {
    if (!current()) {
      return 'changed'
    }
    if (!(await confirm())) {
      return 'cancelled'
    }
    const history = current()
    if (!history) {
      return 'changed'
    }
    await history.replace(row, null)
    return 'removed'
  }
}
