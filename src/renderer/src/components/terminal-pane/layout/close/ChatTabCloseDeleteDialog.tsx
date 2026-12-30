import { Suspense } from 'react'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useChatTabCloseDeleteConfirmStore } from '@/store/slices/tabs/closing/chat-tab-close-delete-confirm'

const ChatTabCloseDeleteDialogSurface = lazy(() => import('./ChatTabCloseDeleteDialogSurface'))

export default function ChatTabCloseDeleteDialog(): React.JSX.Element | null {
  const hasRequest = useChatTabCloseDeleteConfirmStore(
    (state) => state.chatTabCloseDeleteConfirm !== null
  )
  const hasOpened = useLatchedOpen(hasRequest)

  if (!hasOpened) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <ChatTabCloseDeleteDialogSurface />
    </Suspense>
  )
}
