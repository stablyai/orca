import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { Collection } from '../../../../../../shared/collection-types'
import { canJoinCollections, collectionDropWrites } from '@/store/collections/collection-host'
import { dropWriteRows, type DraggedWorktreeCopies } from '../drag/dragged-worktree-copies'

export type CollectionDialogs = ReturnType<typeof useCollectionDialogs>

// Delete/add-worktrees flows for collections, plus the drop-on-header membership commit.
export function useCollectionDialogs() {
  const deleteCollection = useAppStore((s) => s.deleteCollection)
  const updateWorktreeMeta = useAppStore((s) => s.updateWorktreeMeta)
  const [collectionDeleteDialog, setCollectionDeleteDialog] = useState<{
    collectionId: string
    name: string
  } | null>(null)
  const [addWorktreesCollection, setAddWorktreesCollection] = useState<Collection | null>(null)

  const handleDeleteCollection = useCallback((collectionId: string, name: string) => {
    setCollectionDeleteDialog({ collectionId, name })
  }, [])

  const handleAddWorktreesToCollection = useCallback((collection: Collection) => {
    setAddWorktreesCollection(collection)
  }, [])

  const handleDropWorktreesOnCollection = useCallback(
    (
      worktreeIds: readonly string[],
      collectionId: string,
      draggedCopies?: DraggedWorktreeCopies
    ) => {
      const state = useAppStore.getState()
      // Why: IDs repeat across hosts; write only the dragged copies, each to its own host.
      const rows = worktreeIds.flatMap(dropWriteRows(state, draggedCopies).status)
      const writes = collectionDropWrites(rows, collectionId, (row) =>
        canJoinCollections(state, state.collectionsHostId, row)
      )
      for (const { worktreeId, updates, executionHostId, displayName } of writes) {
        // Why: per-row writes return { ok }, so a failed drop is reported instead of only logged.
        void updateWorktreeMeta(worktreeId, updates, { executionHostId }).then((result) => {
          if (!result.ok) {
            console.error('Failed to add worktree to collection:', result.error)
            toast.error(
              translate(
                'auto.components.sidebar.AddCollectionDialog.addWorktreeFailed',
                'Could not add {{value0}} to the collection',
                { value0: displayName }
              )
            )
          }
        })
      }
    },
    [updateWorktreeMeta]
  )

  const handleConfirmDeleteCollection = useCallback(async (): Promise<boolean> => {
    if (!collectionDeleteDialog) {
      return false
    }
    const deleted = await deleteCollection(collectionDeleteDialog.collectionId)
    if (!deleted) {
      toast.error(
        translate(
          'auto.components.sidebar.WorktreeList.collectionDeleteFailed',
          'Failed to delete collection'
        )
      )
      return false
    }
    // Why: the dialog owns the close — clearing state here races its finally block.
    return true
  }, [collectionDeleteDialog, deleteCollection])

  return {
    collectionDeleteDialog,
    setCollectionDeleteDialog,
    addWorktreesCollection,
    setAddWorktreesCollection,
    handleDeleteCollection,
    handleAddWorktreesToCollection,
    handleDropWorktreesOnCollection,
    handleConfirmDeleteCollection
  }
}
