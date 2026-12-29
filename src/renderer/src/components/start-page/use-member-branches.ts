import { useEffect, useSyncExternalStore } from 'react'
import {
  clearComposerFormMemberDrafts,
  getComposerMemberDraft,
  offeredGitMembers,
  restoreComposerMemberDraft,
  subscribeComposerMemberBaseBranches,
  type SavedMemberBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The repos and base branches picked for a project of several repos, which the form keeps outside itself. */
export function useMemberBranches(
  /** The page's draft scope; null for the dialog. */
  form: string | null,
  /** The project, computer and recipe the picks are for: another of any starts over. */
  target: string,
  /** Null until the form has found its project. */
  projectId: string | null | undefined,
  saved: SavedMemberBranches | undefined,
  isRestoredTarget: boolean,
  isFolderProject: boolean
): SavedMemberBranches | undefined {
  const draft = useSyncExternalStore(subscribeComposerMemberBaseBranches, () =>
    getComposerMemberDraft(form, projectId)
  )
  useEffect(() => () => clearComposerFormMemberDrafts(form), [form, target])
  // Undefined while the project is still loading; the picks then wait.
  const members = useAppStoreKey('projects').find(({ id }) => id === projectId)?.members
  useEffect(() => {
    if (!saved || !members) {
      return
    }
    const offered = new Set(offeredGitMembers(members, isFolderProject).map(({ id }) => id))
    const { memberBaseBranches = {}, selectedGitMemberIds = [] } = saved.draft
    const fits = [...Object.keys(memberBaseBranches), ...selectedGitMemberIds].every((id) =>
      offered.has(id)
    )
    if (fits && isRestoredTarget && projectId && saved.projectId === projectId) {
      restoreComposerMemberDraft(form, projectId, saved.draft)
    }
  }, [form, isFolderProject, isRestoredTarget, members, projectId, saved])
  if (!projectId || (isRestoredTarget && !members)) {
    return saved
  }
  return Object.keys(draft).length > 0 ? { projectId, draft } : undefined
}
