import { createListenerSet } from '../../../../../shared/collections/listener-set'
import type { ProjectMember } from '#shared/project/project-types'

export type MemberDraft = {
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
}

export type SavedMemberBranches = { projectId: string; draft: MemberDraft }

/** The repos the form offers to pick from; a git project on its own offers none. */
export function offeredGitMembers(members: ProjectMember[], isFolderProject: boolean) {
  return isFolderProject || members.length > 1 ? members.filter(({ kind }) => kind === 'git') : []
}

/** Whose picks they are: a start page's, by its draft scope, or null for the dialog's. */
type MemberForm = string | null

const drafts = new Map<MemberForm, Map<string, MemberDraft>>()
const listeners = createListenerSet()
const EMPTY_DRAFT: MemberDraft = Object.freeze({})

export const subscribeComposerMemberBaseBranches = listeners.subscribe

export function getComposerMemberDraft(
  form: MemberForm,
  projectId: string | null | undefined
): MemberDraft {
  return (projectId && drafts.get(form)?.get(projectId)) || EMPTY_DRAFT
}

function keepDraft(form: MemberForm, projectId: string, draft: MemberDraft): void {
  drafts.set(form, (drafts.get(form) ?? new Map<string, MemberDraft>()).set(projectId, draft))
  listeners.notify()
}

/** Puts a saved draft's picks back, unless the user picked here already. */
export function restoreComposerMemberDraft(
  form: MemberForm,
  projectId: string,
  draft: MemberDraft
): void {
  if (!drafts.get(form)?.has(projectId)) {
    keepDraft(form, projectId, draft)
  }
}

export function setComposerMemberBaseBranch(
  form: MemberForm,
  projectId: string,
  memberId: string,
  value: string
): void {
  const current = getComposerMemberDraft(form, projectId)
  const next = { ...current.memberBaseBranches }
  if (value.trim()) {
    next[memberId] = value.trim()
  } else {
    delete next[memberId]
  }
  keepDraft(form, projectId, { ...current, memberBaseBranches: next })
}

export function setComposerGitMembers(
  form: MemberForm,
  projectId: string,
  selectedGitMemberIds: string[]
): void {
  keepDraft(form, projectId, { ...getComposerMemberDraft(form, projectId), selectedGitMemberIds })
}

export function clearComposerMemberBaseBranches(
  form: MemberForm,
  projectId: string | null | undefined
): void {
  if (projectId && drafts.get(form)?.delete(projectId)) {
    listeners.notify()
  }
}

/** Drops a form's picks for every project. */
export function clearComposerFormMemberDrafts(form: MemberForm): void {
  if (drafts.delete(form)) {
    listeners.notify()
  }
}
