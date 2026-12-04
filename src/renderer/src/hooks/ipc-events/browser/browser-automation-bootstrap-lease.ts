import {
  acquireBrowserAutomationVisibility,
  releaseBrowserAutomationVisibility
} from '@/components/browser-pane/host-guest/retention/browser-automation-visibility-store'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'

const BROWSER_AUTOMATION_BOOTSTRAP_LEASE_MS = 10_000
const browserAutomationBootstrapLeaseByPageId = new Map<string, { token: string; timer: number }>()

function releaseBrowserAutomationBootstrapLease(browserPageId: string): void {
  const existing = browserAutomationBootstrapLeaseByPageId.get(browserPageId)
  if (!existing) {
    return
  }
  window.clearTimeout(existing.timer)
  releaseBrowserAutomationVisibility(existing.token)
  browserAutomationBootstrapLeaseByPageId.delete(browserPageId)
}

function findBrowserPageWorktreeId(store: AppState, browserPageId: string): string | null {
  for (const [worktreeId, browserTabs] of Object.entries(store.browserTabsByWorktree)) {
    for (const workspace of browserTabs) {
      if (
        workspace.id === browserPageId ||
        workspace.activePageId === browserPageId ||
        workspace.pageIds?.includes(browserPageId)
      ) {
        return worktreeId
      }
    }
  }
  for (const pages of Object.values(store.browserPagesByWorkspace)) {
    const page = pages.find((candidate) => candidate.id === browserPageId)
    if (page) {
      return page.worktreeId
    }
  }
  return null
}

function isBrowserPageInWorktree(
  store: AppState,
  worktreeId: string,
  browserPageId: string
): boolean {
  for (const workspace of store.browserTabsByWorktree[worktreeId] ?? []) {
    if (
      workspace.id === browserPageId ||
      workspace.activePageId === browserPageId ||
      workspace.pageIds?.includes(browserPageId) ||
      store.browserPagesByWorkspace[workspace.id]?.some((page) => page.id === browserPageId)
    ) {
      return true
    }
  }
  return false
}

export function acquireBrowserAutomationBootstrapLease(
  worktreeId: string | null | undefined,
  browserPageId?: string | null,
  options?: { floatingOnly?: boolean }
): void {
  const store = useAppStore.getState()
  const targetWorktreeId = options?.floatingOnly
    ? worktreeId != null
      ? isFloatingWorkspaceId(worktreeId)
        ? worktreeId
        : null
      : browserPageId &&
          isBrowserPageInWorktree(store, FLOATING_TERMINAL_WORKTREE_ID, browserPageId)
        ? FLOATING_TERMINAL_WORKTREE_ID
        : null
    : (worktreeId ??
      (browserPageId ? findBrowserPageWorktreeId(store, browserPageId) : null) ??
      store.activeWorktreeId)
  if (!targetWorktreeId) {
    return
  }
  // FloatingTerminalPanel mounts at app root; waking the regular terminal workbench only churns unrelated worktrees.
  if (!isFloatingWorkspaceId(targetWorktreeId)) {
    requestBackgroundTerminalWorktreeMount({ worktreeId: targetWorktreeId })
  }
  let targetBrowserPageId = browserPageId ?? null
  if (!targetBrowserPageId) {
    const browserTabs = store.browserTabsByWorktree[targetWorktreeId] ?? []
    const activeWorkspaceId = store.activeBrowserTabIdByWorktree[targetWorktreeId] ?? null
    const workspace =
      browserTabs.find((tab) => tab.id === activeWorkspaceId) ?? browserTabs[0] ?? null
    targetBrowserPageId =
      workspace?.activePageId ?? workspace?.pageIds?.[0] ?? workspace?.id ?? null
  }
  if (!targetBrowserPageId) {
    return
  }

  releaseBrowserAutomationBootstrapLease(targetBrowserPageId)
  const token = acquireBrowserAutomationVisibility(targetBrowserPageId)
  const timer = window.setTimeout(() => {
    releaseBrowserAutomationBootstrapLease(targetBrowserPageId)
  }, BROWSER_AUTOMATION_BOOTSTRAP_LEASE_MS)
  browserAutomationBootstrapLeaseByPageId.set(targetBrowserPageId, { token, timer })
}
