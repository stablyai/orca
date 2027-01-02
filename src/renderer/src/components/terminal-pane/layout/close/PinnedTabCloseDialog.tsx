import { useLatchedOpen } from '@/hooks/use-latched-open'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

const PinnedTabCloseDialogSurface = lazyWithLocalRetry(
  () => import('./PinnedTabCloseDialogSurface')
)

/** Store-driven confirmation lets keyboard, native menu and CLI closes share the pinned-tab guard outside React context. */
export default function PinnedTabCloseDialog(): React.JSX.Element | null {
  const request = useAppStoreKey('pinnedTabCloseConfirm')
  const hasOpened = useLatchedOpen(request !== null)

  if (!hasOpened) {
    return null
  }

  return (
    <LazyOverlayBoundary
      boundaryId="dialog.pinned-tab-close"
      openKey={request}
      onFail={appStoreActions.dismissPinnedTabClose}
    >
      <PinnedTabCloseDialogSurface fallback={null} />
    </LazyOverlayBoundary>
  )
}
