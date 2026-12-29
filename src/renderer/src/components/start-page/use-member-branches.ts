import { useEffect, useSyncExternalStore } from 'react'
import {
  clearComposerFormMemberDrafts,
  getComposerMemberDraft,
  restoreComposerMemberDraft,
  subscribeComposerMemberBaseBranches,
  type SavedMemberBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'

/** The repos and base branches picked for a project of several repos, which the form keeps outside itself. */
export function useMemberBranches(
  /** The page's draft scope; null for the dialog. */
  form: string | null,
  /** The project, computer and recipe the picks are for: another of any starts over. */
  target: string,
  /** Null until the form has found its project. */
  projectId: string | null | undefined,
  saved: SavedMemberBranches | undefined,
  isRestoredTarget: boolean
): SavedMemberBranches | undefined {
  const draft = useSyncExternalStore(subscribeComposerMemberBaseBranches, () =>
    getComposerMemberDraft(form, projectId)
  )
  useEffect(() => () => clearComposerFormMemberDrafts(form), [form, target])
  useEffect(() => {
    if (isRestoredTarget && projectId && saved?.projectId === projectId) {
      restoreComposerMemberDraft(form, projectId, saved.draft)
    }
  }, [form, isRestoredTarget, projectId, saved])
  if (!projectId) {
    return saved
  }
  return Object.keys(draft).length > 0 ? { projectId, draft } : undefined
}
