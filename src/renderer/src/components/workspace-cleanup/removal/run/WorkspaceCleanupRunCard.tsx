import React, { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useWindowSupportsStatusBar } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorkspaceCleanupRunStore } from './workspace-cleanup-run-store'

const LazyWorkspaceCleanupRunCardContent = lazyWithRetry(
  () =>
    import('./WorkspaceCleanupRunCardContent').then((module) => ({
      default: module.WorkspaceCleanupRunCardContent
    })),
  { reloadKey: 'workspace-cleanup-run-card-content' }
)

/** Bottom-right card for a delete that outlives its dialog; stays until minimized or dismissed. */
export function WorkspaceCleanupRunCard(): React.JSX.Element | null {
  const run = useWorkspaceCleanupRunStore((s) => s.run)
  const minimized = useWorkspaceCleanupRunStore((s) => s.minimized)
  const dialogOpen = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'workspace-cleanup'
  )
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const dismissRun = useWorkspaceCleanupRunStore((s) => s.dismissRun)
  const setMinimized = useWorkspaceCleanupRunStore((s) => s.setMinimized)
  const supportsStatusBar = useWindowSupportsStatusBar()
  // Pure workspace and tab windows omit the status bar, so they cannot minimize this card into it.
  const canMinimizeToStatusBar = statusBarVisible && supportsStatusBar
  // The dialog already shows this run, and minimizing moves it to the status bar only when the bar is visible.
  if (run === null || dialogOpen || (minimized && canMinimizeToStatusBar)) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyWorkspaceCleanupRunCardContent
        run={run}
        onDismiss={() => dismissRun(run.id)}
        onMinimize={canMinimizeToStatusBar ? () => setMinimized(true) : undefined}
      />
    </Suspense>
  )
}
