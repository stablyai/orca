import { hostWorktreePin } from '../../../shared/worktree-account-pin-settings'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'

type PtyWorktrees = {
  ptysById: ReadonlyMap<string, { worktreeId: string }>
  getPtyRecordForPaneKey?(paneKey: string): { worktreeId: string } | undefined
}

/** Worker accounts (#9496): a pinned worktree's chats and terminals wait for their own account's
 *  reset (terminal-usage-limit-pauses), so automatic switching neither moves them nor switches for them. */
export function withPinnedWorktrees<
  A extends Pick<AutomaticSwitchAdapter, 'provider' | 'terminal'>
>(
  adapter: A,
  settings: () => object,
  ptys: PtyWorktrees
): A & Pick<AutomaticSwitchAdapter, 'excludesWorkspace'> {
  const pinned = (worktreeId: string | undefined) =>
    hostWorktreePin(settings(), adapter.provider, worktreeId) !== undefined
  const paneWorktree = (paneKey: string) => ptys.getPtyRecordForPaneKey?.(paneKey)?.worktreeId
  const terminal = adapter.terminal
  if (!terminal) {
    return { ...adapter, excludesWorkspace: pinned }
  }
  const { ptyIds, paneForKey, limit } = terminal
  return {
    ...adapter,
    excludesWorkspace: pinned,
    terminal: {
      ...terminal,
      panes: async () => (await terminal.panes()).filter((pane) => !pinned(pane.pty.worktreeId)),
      ...(ptyIds && {
        ptyIds: () => [...ptyIds()].filter((id) => !pinned(ptys.ptysById.get(id)?.worktreeId))
      }),
      ...(paneForKey && {
        paneForKey: (paneKey) => (pinned(paneWorktree(paneKey)) ? null : paneForKey(paneKey))
      }),
      ...(limit && {
        limit: (row, now) =>
          pinned(row.worktreeId ?? paneWorktree(row.paneKey)) ? null : limit(row, now)
      })
    }
  }
}
