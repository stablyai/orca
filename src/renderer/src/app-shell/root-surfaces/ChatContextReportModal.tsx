import { ModalBoundary } from './app-root-surface-boundaries'
import { NativeChatContextReportDialog } from './app-root-lazy-surfaces'

// Root-hosted like the chat usage dialog; its own file keeps AppRootSurfaces within max-lines.
export function ChatContextReportModal({ open }: { open: boolean }): React.JSX.Element | null {
  return open ? (
    <ModalBoundary boundaryId="modal.chat-context-report" resetKey>
      <NativeChatContextReportDialog />
    </ModalBoundary>
  ) : null
}
