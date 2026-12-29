import { useEffect, useState, useSyncExternalStore } from 'react'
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
  const [opening] = useState(saved)
  // Decided once, at the first list of repos, so no later change brings the opening picks back.
  const [accepted, setAccepted] = useState<boolean>()
  // A project missing for a moment keeps its picks.
  const [known, setKnown] = useState({ projectId, target })
  if (projectId && (projectId !== known.projectId || target !== known.target)) {
    setKnown({ projectId, target })
  }
  const draft = useSyncExternalStore(subscribeComposerMemberBaseBranches, () =>
    getComposerMemberDraft(form, known.projectId)
  )
  useEffect(() => () => clearComposerFormMemberDrafts(form), [form, known.target])
  // Undefined while the project is still loading; the picks then wait.
  const members = useAppStoreKey('projects').find(({ id }) => id === projectId)?.members
  if (accepted === undefined && opening && projectId && (members || !isRestoredTarget)) {
    const offered = new Set(offeredGitMembers(members ?? [], isFolderProject).map(({ id }) => id))
    const { memberBaseBranches = {}, selectedGitMemberIds = [] } = opening.draft
    setAccepted(
      isRestoredTarget &&
        opening.projectId === projectId &&
        [...Object.keys(memberBaseBranches), ...selectedGitMemberIds].every((id) => offered.has(id))
    )
  }
  useEffect(() => {
    if (accepted && opening) {
      restoreComposerMemberDraft(form, opening.projectId, opening.draft)
    }
  }, [accepted, form, opening])
  if (accepted === undefined && isRestoredTarget && opening) {
    return opening
  }
  return known.projectId && Object.keys(draft).length > 0
    ? { projectId: known.projectId, draft }
    : undefined
}
