import { resolveDrawnTerminalTab } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { ownsGlobalSelection } from '@/store/workspaces/selection/global-selection-owner'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import type { TerminalPaneRevealTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'

/** Under main's 10 s reveal limit, so a pane that never appears is answered rather than timed out. */
export const SHOWN_TERMINAL_PANE_TIMEOUT_MS = 8_000

type PaneTarget = Pick<TerminalPaneRevealTarget, 'worktreeId' | 'tabId' | 'leafId'>

export type WaitForShownTerminalPaneOptions = {
  deadlineAtMs?: number
  signal?: AbortSignal
}

function isTerminalPaneShown(state: AppState, target: PaneTarget): boolean {
  const workspaceShown =
    isFloatingWorkspaceId(target.worktreeId) ||
    (state.activeView === 'terminal' && ownsGlobalSelection(state, target.worktreeId))
  const layout = state.terminalLayoutsByTabId[target.tabId]
  const paneVisible =
    !target.leafId ||
    (collectLeafIds(layout?.root).includes(target.leafId) &&
      (!layout?.expandedLeafId || layout.expandedLeafId === target.leafId))
  const tab =
    resolveDrawnTerminalTab(state, target.worktreeId, target.tabId) ??
    findTabByIdOrChatAlias(state.unifiedTabsByWorktree[target.worktreeId], target.tabId)
  return (
    workspaceShown &&
    paneVisible &&
    tab !== undefined &&
    resolveWebSessionVisibleTabId(state, target.worktreeId) === tab.id
  )
}

export function waitForShownTerminalPane(
  target: PaneTarget,
  options?: WaitForShownTerminalPaneOptions
): Promise<boolean> {
  const isExpired = (): boolean =>
    options?.signal?.aborted === true ||
    (options?.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs)
  const shown = (): boolean => isTerminalPaneShown(useAppStore.getState(), target)
  if (isExpired()) {
    return Promise.resolve(false)
  }
  if (shown()) {
    return Promise.resolve(true)
  }
  const remainingMs =
    options?.deadlineAtMs !== undefined
      ? Math.min(SHOWN_TERMINAL_PANE_TIMEOUT_MS, options.deadlineAtMs - Date.now())
      : SHOWN_TERMINAL_PANE_TIMEOUT_MS
  if (remainingMs <= 0) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let settled = false
    const settle = (value: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      unsubscribe()
      clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => settle(false)
    const unsubscribe = subscribeAppStoreKeys(
      [
        'activeGroupIdByWorktree',
        'activeView',
        'activeWorktreeId',
        'groupsByWorktree',
        'terminalLayoutsByTabId',
        'unifiedTabsByWorktree'
      ],
      () => {
        if (shown()) {
          settle(true)
          return
        }
        if (isExpired()) {
          settle(false)
        }
      }
    )
    const timer = setTimeout(() => settle(shown()), remainingMs)
    options?.signal?.addEventListener('abort', onAbort, { once: true })
  })
}
