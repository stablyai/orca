import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { assignCollectionMembership, sortCollectionsByOrder } from '../../../../shared/collections'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  canJoinCollections,
  hostOptionFor,
  isHostlessTwin
} from '@/store/collections/collection-host'

type MetaWriteResult = { ok: true } | { ok: false; error: string }

// Why: updateWorktreeMeta resolves { ok: false } on failure instead of rejecting.
function toastIfFailed(result: MetaWriteResult, message: string): void {
  if (!result.ok) {
    console.error('Failed to update collection membership:', result.error)
    toast.error(message)
  }
}

// Why: a host switch can land while the menu or name dialog is open, so writes recheck the gate.
function canJoinNow(worktree: Pick<Worktree, 'id' | 'hostId'>): boolean {
  const state = useAppStore.getState()
  return canJoinCollections(state, state.collectionsHostId, worktree)
}

// Why: a slow create can finish after other membership edits, so writes start from the stored row.
function latestCollectionIds(
  worktree: Pick<Worktree, 'id' | 'hostId' | 'collectionIds'>
): string[] | undefined {
  const stored = useAppStore.getState().getKnownWorktreeById(worktree.id, worktree.hostId)
  return (stored ?? worktree).collectionIds
}

/** Collection membership gestures for one worktree's context menu. */
export function useWorktreeCollectionActions(worktree: Worktree) {
  const collections = useAppStore((s) => s.collections)
  const createCollection = useAppStore((s) => s.createCollection)
  const updateWorktreeMeta = useAppStore((s) => s.updateWorktreeMeta)
  const canJoin = useAppStore((s) => canJoinCollections(s, s.collectionsHostId, worktree))
  // Why: a remove would land on whichever copy the store finds first, so twins get no menu.
  const ambiguous = useAppStore((s) => isHostlessTwin(s, worktree))
  // Why: each open gets a fresh dialog instance (keyed by session), so a slow earlier submit
  // can't close a dialog reopened after it was cancelled.
  const [createDialog, setCreateDialog] = useState({ open: false, session: 0 })
  const setCreateCollectionDialogOpen = useCallback((open: boolean) => {
    setCreateDialog((current) => ({
      open,
      session: open && !current.open ? current.session + 1 : current.session
    }))
  }, [])

  const sortedCollections = useMemo(() => sortCollectionsByOrder(collections), [collections])
  const memberCollections = useMemo(
    () =>
      ambiguous
        ? []
        : sortedCollections.filter((entry) => worktree.collectionIds?.includes(entry.id)),
    [ambiguous, sortedCollections, worktree.collectionIds]
  )
  const addableCollections = useMemo(
    () => sortedCollections.filter((entry) => !worktree.collectionIds?.includes(entry.id)),
    [sortedCollections, worktree.collectionIds]
  )
  // Why: a feature worktree lives in one workstream (move); only the primary checkout sits in many.
  const exclusiveCollectionMembership = !worktree.isMainWorktree
  // Why: worktree IDs repeat across hosts, so writes name this copy's host when it has one.
  const hostOption = useMemo(() => hostOptionFor({ hostId: worktree.hostId }), [worktree.hostId])

  const handleAddToCollection = useCallback(
    async (collectionId: string): Promise<void> => {
      const failed = translate(
        'auto.components.sidebar.AddCollectionDialog.addWorktreeFailed',
        'Could not add {{value0}} to the collection',
        { value0: worktree.displayName }
      )
      if (!canJoinNow({ id: worktree.id, hostId: worktree.hostId })) {
        toast.error(failed)
        return
      }
      const collectionIds = assignCollectionMembership(
        latestCollectionIds({
          id: worktree.id,
          hostId: worktree.hostId,
          collectionIds: worktree.collectionIds
        }),
        collectionId,
        {
          exclusive: exclusiveCollectionMembership
        }
      )
      toastIfFailed(await updateWorktreeMeta(worktree.id, { collectionIds }, hostOption), failed)
    },
    [
      updateWorktreeMeta,
      worktree.id,
      worktree.hostId,
      worktree.collectionIds,
      worktree.displayName,
      exclusiveCollectionMembership,
      hostOption
    ]
  )
  const handleRemoveFromCollection = useCallback(
    (collectionId: string) => {
      const collectionIds = (
        latestCollectionIds({
          id: worktree.id,
          hostId: worktree.hostId,
          collectionIds: worktree.collectionIds
        }) ?? []
      ).filter((id) => id !== collectionId)
      void updateWorktreeMeta(worktree.id, { collectionIds }, hostOption).then((result) =>
        toastIfFailed(
          result,
          translate(
            'auto.components.sidebar.WorktreeContextMenu.removeFromCollectionFailed',
            'Could not remove {{value0}} from the collection',
            { value0: worktree.displayName }
          )
        )
      )
    },
    [
      updateWorktreeMeta,
      worktree.id,
      worktree.hostId,
      worktree.collectionIds,
      worktree.displayName,
      hostOption
    ]
  )
  const handleSubmitNewCollection = useCallback(
    async (name: string) => {
      const created = canJoinNow({ id: worktree.id, hostId: worktree.hostId })
        ? await createCollection(name)
        : null
      if (!created) {
        toast.error(
          translate(
            'auto.components.sidebar.AddCollectionDialog.createFailed',
            'Could not create the collection'
          )
        )
        // Why: rejecting keeps the name dialog open for a retry.
        throw new Error('Collection was not created')
      }
      // Why: the collection exists now, so a failed membership write toasts but still closes;
      // retrying from the dialog would create a second collection.
      await handleAddToCollection(created.id)
    },
    [createCollection, handleAddToCollection, worktree.id, worktree.hostId]
  )

  return {
    addableCollections,
    canJoin,
    createCollectionDialogOpen: createDialog.open,
    createCollectionDialogSession: createDialog.session,
    exclusiveCollectionMembership,
    handleAddToCollection,
    handleRemoveFromCollection,
    handleSubmitNewCollection,
    memberCollections,
    setCreateCollectionDialogOpen
  }
}
