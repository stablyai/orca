import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useIndexShortcutHintPrefix } from '@/lib/keyboard/index-shortcut-hints'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getVisibleWorktreeShortcutTargets,
  subscribeVisibleWorktreeShortcutTargets
} from './visible-worktrees'

/** While the workspace "select 1–9" hints show: the keys that reach this row, if any. */
export function useWorktreeShortcutKeys(
  worktreeId: string,
  hostId: Worktree['hostId']
): string[] | undefined {
  const prefix = useIndexShortcutHintPrefix('workspace.selectByIndex')
  // The jump runs only in the terminal view (workspace-shortcut-ipc-bridge), so no digit elsewhere.
  const terminalView = useAppStoreKey('activeView', (view) => view === 'terminal')
  const shown = prefix !== null && terminalView
  const digit = useCallback((): string | undefined => {
    if (!shown) {
      return undefined
    }
    // Same list and host identity the shortcut indexes, so the badge never disagrees with the jump.
    const index = getVisibleWorktreeShortcutTargets()
      .slice(0, 9)
      .findIndex(
        (target) =>
          target.id === worktreeId && (target.executionHostId ?? null) === (hostId ?? null)
      )
    return index === -1 ? undefined : String(index + 1)
  }, [hostId, shown, worktreeId])
  const shownDigit = useSyncExternalStore(subscribeVisibleWorktreeShortcutTargets, digit)
  return useMemo(
    () => (prefix && shownDigit ? [...prefix, shownDigit] : undefined),
    [prefix, shownDigit]
  )
}
