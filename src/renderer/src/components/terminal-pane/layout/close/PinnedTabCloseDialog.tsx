import { Suspense } from 'react'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const PinnedTabCloseDialogSurface = lazy(() => import('./PinnedTabCloseDialogSurface'))

/** Store-driven confirmation lets keyboard, native menu and CLI closes share the pinned-tab guard outside React context. */
export default function PinnedTabCloseDialog(): React.JSX.Element | null {
  const hasRequest = useAppStoreKey(
    'pinnedTabCloseConfirm',
    (pinnedTabCloseConfirm) => pinnedTabCloseConfirm !== null
  )
  const hasOpened = useLatchedOpen(hasRequest)

  if (!hasOpened) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <PinnedTabCloseDialogSurface />
    </Suspense>
  )
}
