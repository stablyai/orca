import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { OwnershipTransferredEditorDraft } from '../../../../shared/window-ownership/window-ownership-contracts'

const PENDING_DRAFT_HANDOFF_TTL_MS = 5_000

type PendingDraftEntry = {
  readonly draft: OwnershipTransferredEditorDraft
  readonly expiresAt: number
}

function draftKey(worktreeId: string, filePath: string): string {
  return `${worktreeId}\0${filePath}`
}

/**
 * Re-hydrate flushed unsaved editor drafts into a live receiving window when a workspace moves in (Decision 4).
 * Handles both orderings: layout frame arriving before ownership:moved, or ownership:moved arriving first.
 */
export function registerWindowOwnershipDraftHandoff(unsubs: (() => void)[]): void {
  const ownership = window.api.ownership
  if (!ownership?.onMoved) {
    return
  }

  const pending = new Map<string, PendingDraftEntry>()

  const applyPendingDrafts = (): void => {
    if (pending.size === 0) {
      return
    }
    const now = Date.now()
    const state = useAppStore.getState()
    for (const [key, entry] of pending) {
      if (now >= entry.expiresAt) {
        pending.delete(key)
        continue
      }
      const { draft } = entry
      const matchingFiles = state.openFiles.filter(
        (file) =>
          file.worktreeId === draft.worktreeId &&
          file.filePath === draft.filePath &&
          file.mode === 'edit' &&
          file.readOnly !== true
      )
      if (matchingFiles.length === 0) {
        continue
      }
      pending.delete(key)
      for (const file of matchingFiles) {
        state.setEditorDraft(file.id, draft.content)
        state.markFileDirty(file.id, true)
      }
    }
  }

  unsubs.push(
    ownership.onMoved((notice) => {
      if (notice.toWindowKey !== currentWindowKey() || !notice.editorDrafts?.length) {
        return
      }
      const expiresAt = Date.now() + PENDING_DRAFT_HANDOFF_TTL_MS
      for (const draft of notice.editorDrafts) {
        pending.set(draftKey(draft.worktreeId, draft.filePath), { draft, expiresAt })
      }
      applyPendingDrafts()
    })
  )

  unsubs.push(
    useAppStore.subscribe((next, prev) => {
      if (pending.size > 0 && next.openFiles !== prev.openFiles) {
        applyPendingDrafts()
      }
    })
  )
}
