import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ModalBoundary } from './app-root-surface-boundaries'
import {
  NativeChatAccountUsageDialog,
  NativeChatContextReportDialog
} from './app-root-lazy-surfaces'

/** Chat dialogs hosted at the app root, like SidebarModalHost; its own file keeps AppRootSurfaces within max-lines. */
export function ChatModalHost(): React.JSX.Element | null {
  const activeModal = useAppStoreKey('activeModal')
  if (activeModal === 'chat-account-usage') {
    return (
      <ModalBoundary boundaryId="modal.chat-account-usage" resetKey>
        <NativeChatAccountUsageDialog />
      </ModalBoundary>
    )
  }
  return activeModal === 'chat-context-report' ? (
    <ModalBoundary boundaryId="modal.chat-context-report" resetKey>
      <NativeChatContextReportDialog />
    </ModalBoundary>
  ) : null
}
