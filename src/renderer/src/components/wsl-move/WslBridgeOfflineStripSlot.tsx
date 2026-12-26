import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const LazyWslBridgeOfflineWorkspaceStrip = lazyWithRetry(
  () =>
    import('./WslBridgeOfflineWorkspaceStrip').then((module) => ({
      default: module.WslBridgeOfflineWorkspaceStrip
    })),
  { reloadKey: 'wsl-bridge-offline-workspace-strip' }
)

export function WslBridgeOfflineStripSlot({
  worktreeId
}: {
  worktreeId: string | null
}): React.JSX.Element | null {
  const offline = useAppStoreKey('wslBridgeOffline')
  return offline && worktreeId ? (
    <Suspense fallback={null}>
      <LazyWslBridgeOfflineWorkspaceStrip key={worktreeId} worktreeId={worktreeId} />
    </Suspense>
  ) : null
}
