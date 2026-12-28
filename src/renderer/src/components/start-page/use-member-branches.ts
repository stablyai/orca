import { useEffect, useSyncExternalStore } from 'react'
import {
  getComposerMemberDraft,
  restoreComposerMemberDraft,
  subscribeComposerMemberBaseBranches,
  type SavedMemberBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'

import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** The repos and base branches picked for a project of several repos, which the form keeps outside itself. */
export function useMemberBranches(
  /** Null outside the start page, and until the form has found its project. */
  projectId: string | null | undefined,
  saved: SavedMemberBranches | undefined
): SavedMemberBranches | undefined {
  const draft = useSyncExternalStore(
    projectId ? subscribeComposerMemberBaseBranches : subscribeToNothing,
    () => getComposerMemberDraft(projectId)
  )
  useEffect(() => {
    if (projectId && saved?.projectId === projectId) {
      restoreComposerMemberDraft(projectId, saved.draft)
    }
  }, [projectId, saved])
  if (!projectId) {
    return saved
  }
  return Object.keys(draft).length > 0 ? { projectId, draft } : undefined
}
