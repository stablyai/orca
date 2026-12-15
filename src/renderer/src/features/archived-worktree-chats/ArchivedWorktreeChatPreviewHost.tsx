import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'

const ArchivedWorktreeChatPreviewDialog = lazy(() => import('./ArchivedWorktreeChatPreviewDialog'))

export function ArchivedWorktreeChatPreviewHost(): React.JSX.Element | null {
  const hasPreview = useArchivedWorktreeChatsStore((s) => s.previewEntryId !== null)
  if (!hasPreview) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <ModalBoundary boundaryId="modal.archived-worktree-chat-preview" resetKey>
        <ArchivedWorktreeChatPreviewDialog />
      </ModalBoundary>
    </Suspense>
  )
}
