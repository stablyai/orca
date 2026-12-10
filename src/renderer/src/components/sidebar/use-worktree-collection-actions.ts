import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { sortCollectionsByOrder } from '../../../../shared/collections'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  canJoinCollections,
  collectionMembershipWrite,
  hostOptionFor,
  isHostlessTwin,
  type CollectionMembershipWrite
} from '@/store/collections/collection-host'

const addFailedMessage = (displayName: string): string =>
  translate(
    'auto.components.sidebar.AddCollectionDialog.addWorktreeFailed',
    'Could not add {{value0}} to the collection',
    { value0: displayName }
  )

/** Writes one membership change; a failure toasts instead of stopping the caller's batch. */
export async function writeCollectionMembership(
  write: CollectionMembershipWrite,
  failedMessage = addFailedMessage(write.displayName)
): Promise<void> {
  // Why: updateWorktreeMeta resolves { ok: false } on failure; the catch covers a throw too.
  const result = await useAppStore
    .getState()
    .updateWorktreeMeta(write.worktreeId, write.updates, write.hostOption)
    .catch((error: unknown) => ({ ok: false as const, error: String(error) }))
  if (!result.ok) {
    console.error('Failed to update collection membership:', result.error)
    toast.error(failedMessage)
  }
}

// Why: a slow create can finish after other membership edits, so writes start from the stored row.
function latestCollectionIds(worktree: Pick<Worktree, 'id' | 'hostId' | 'collectionIds'>) {
  const stored = useAppStore.getState().getKnownWorktreeById(worktree.id, worktree.hostId)
  return (stored ?? worktree).collectionIds
}

export function addToCollection(
  worktree: Parameters<typeof collectionMembershipWrite>[0],
  collectionId: string
): Promise<void> {
  return writeCollectionMembership(
    collectionMembershipWrite(
      { ...worktree, collectionIds: latestCollectionIds(worktree) },
      collectionId
    )
  )
}

// Why: a host switch can land while the menu or name dialog is open, so writes recheck the gate.
function canJoinNow(worktree: Pick<Worktree, 'id' | 'hostId'>): boolean {
  const state = useAppStore.getState()
  return canJoinCollections(state, state.collectionsHostId, worktree)
}

/** Collection membership gestures for one worktree's context menu. */
export function useWorktreeCollectionActions(worktree: Worktree) {
  const collections = useAppStore((s) => s.collections)
  const createCollection = useAppStore((s) => s.createCollection)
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

  const handleAddToCollection = useCallback(
    async (collectionId: string): Promise<void> => {
      if (canJoinNow(worktree)) {
        await addToCollection(worktree, collectionId)
      } else {
        toast.error(addFailedMessage(worktree.displayName))
      }
    },
    [worktree]
  )
  const handleRemoveFromCollection = useCallback(
    (collectionId: string) => {
      const collectionIds = (latestCollectionIds(worktree) ?? []).filter(
        (id) => id !== collectionId
      )
      void writeCollectionMembership(
        {
          worktreeId: worktree.id,
          updates: { collectionIds },
          hostOption: hostOptionFor(worktree),
          displayName: worktree.displayName
        },
        translate(
          'auto.components.sidebar.WorktreeContextMenu.removeFromCollectionFailed',
          'Could not remove {{value0}} from the collection',
          { value0: worktree.displayName }
        )
      )
    },
    [worktree]
  )
  const handleSubmitNewCollection = useCallback(
    async (name: string) => {
      const created = canJoinNow(worktree) ? await createCollection(name) : null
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
    [createCollection, handleAddToCollection, worktree]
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
