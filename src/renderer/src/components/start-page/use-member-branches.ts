import { useEffect, useSyncExternalStore } from 'react'
import {
  clearComposerFormMemberDrafts,
  getComposerMemberDraft,
  restoreComposerMemberDraft,
  subscribeComposerMemberBaseBranches,
  type SavedMemberBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'

import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** The repos and base branches picked for a project of several repos, which the form keeps outside itself. */
export function useMemberBranches(
  /** The page's draft scope; null outside the start page. */
  form: string | null,
  /** The project, computer and recipe the picks are for: another of any starts over. */
  target: string,
  /** Null until the form has found its project. */
  projectId: string | null | undefined,
  saved: SavedMemberBranches | undefined
): SavedMemberBranches | undefined {
  const draft = useSyncExternalStore(
    form ? subscribeComposerMemberBaseBranches : subscribeToNothing,
    () => getComposerMemberDraft(form, projectId)
  )
  useEffect(() => (form ? () => clearComposerFormMemberDrafts(form) : undefined), [form, target])
  useEffect(() => {
    if (form && projectId && saved?.projectId === projectId) {
      restoreComposerMemberDraft(form, projectId, saved.draft)
    }
  }, [form, projectId, saved])
  if (!form || !projectId) {
    return saved
  }
  return Object.keys(draft).length > 0 ? { projectId, draft } : undefined
}
