import { useLatchedOpen } from '@/hooks/use-latched-open'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'

const RunningTerminalCloseDialogSurface = lazyWithLocalRetry(
  () => import('./RunningTerminalCloseDialogSurface')
)

/** Store-driven running-process confirmation lets tab/group/floating closes share the pane keyboard guard outside React context. */
export default function RunningTerminalCloseDialog(): React.JSX.Element | null {
  const request = useRunningTerminalCloseConfirmStore((state) => state.runningTerminalCloseConfirm)
  const dismissClose = useRunningTerminalCloseConfirmStore(
    (state) => state.dismissRunningTerminalClose
  )
  const hasPinnedRequest = useAppStoreKey(
    'pinnedTabCloseConfirm',
    (pinnedTabCloseConfirm) => pinnedTabCloseConfirm !== null
  )
  const openRequest = hasPinnedRequest ? null : request
  const hasOpened = useLatchedOpen(openRequest !== null)

  if (!hasOpened) {
    return null
  }

  return (
    <LazyOverlayBoundary
      boundaryId="dialog.running-terminal-close"
      openKey={openRequest}
      onFail={dismissClose}
    >
      <RunningTerminalCloseDialogSurface fallback={null} />
    </LazyOverlayBoundary>
  )
}
