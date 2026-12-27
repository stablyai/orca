import { createListenerSet } from '../../../../../shared/collections/listener-set'

export type MemberDraft = {
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
}

export type SavedMemberBranches = { projectId: string; draft: MemberDraft }

const drafts = new Map<string, MemberDraft>()
const listeners = createListenerSet()
const EMPTY_DRAFT: MemberDraft = Object.freeze({})

export const subscribeComposerMemberBaseBranches = listeners.subscribe

export function getComposerMemberDraft(projectId: string | null | undefined): MemberDraft {
  return (projectId && drafts.get(projectId)) || EMPTY_DRAFT
}

/** Puts a saved draft's picks back, unless the user picked here already. */
export function restoreComposerMemberDraft(projectId: string, draft: MemberDraft): void {
  if (!drafts.has(projectId)) {
    drafts.set(projectId, draft)
    listeners.notify()
  }
}

export function setComposerMemberBaseBranch(
  projectId: string,
  memberId: string,
  value: string
): void {
  const current = getComposerMemberDraft(projectId)
  const next = { ...current.memberBaseBranches }
  if (value.trim()) {
    next[memberId] = value.trim()
  } else {
    delete next[memberId]
  }
  drafts.set(projectId, { ...current, memberBaseBranches: next })
  listeners.notify()
}

export function setComposerGitMembers(projectId: string, selectedGitMemberIds: string[]): void {
  const current = getComposerMemberDraft(projectId)
  drafts.set(projectId, { ...current, selectedGitMemberIds })
  listeners.notify()
}

export function clearComposerMemberBaseBranches(projectId: string | null | undefined): void {
  if (projectId && drafts.delete(projectId)) {
    listeners.notify()
  }
}
