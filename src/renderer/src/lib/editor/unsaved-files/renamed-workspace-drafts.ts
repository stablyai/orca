import {
  awaitRenamedListing,
  isOfferedInNotice
} from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import type { AppState } from '@/store/types'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { isReopened } from './reopened-texts'

/** A paired server's text may be its own copy's; one being reopened or offered is known by its old id. */
const movesWithRename = (draft: PersistedOpenFile): boolean =>
  !draft.runtimeEnvironmentId && !isReopened(draft) && !isOfferedInNotice(draft)

/** Moves a renamed workspace's waiting drafts, which would otherwise open in another workspace. */
export function renameStrandedDrafts(
  { strandedEditorDrafts: stranded }: Pick<AppState, 'strandedEditorDrafts'>,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<Pick<AppState, 'strandedEditorDrafts'>> {
  const moved = stranded?.[oldWorktreeId]?.filter(movesWithRename) ?? []
  if (moved.length === 0) {
    return {}
  }
  awaitRenamedListing(newWorktreeId)
  const { [oldWorktreeId]: held = [], ...others } = stranded
  const kept = held.filter((draft) => !moved.includes(draft))
  return {
    strandedEditorDrafts: {
      ...others,
      ...(kept.length > 0 ? { [oldWorktreeId]: kept } : {}),
      [newWorktreeId]: [
        ...(others[newWorktreeId] ?? []),
        ...moved.map((draft) => ({ ...draft, worktreeId: newWorktreeId }))
      ]
    }
  }
}
