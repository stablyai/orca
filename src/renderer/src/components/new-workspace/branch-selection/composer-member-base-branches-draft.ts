import { createListenerSet } from '../../../../../shared/collections/listener-set'

type MemberDraft = {
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
}

const drafts = new Map<string, MemberDraft>()
const listeners = createListenerSet()
const EMPTY_DRAFT: MemberDraft = Object.freeze({})

export const subscribeComposerMemberBaseBranches = listeners.subscribe

export function getComposerMemberDraft(projectId: string | null | undefined): MemberDraft {
  return (projectId && drafts.get(projectId)) || EMPTY_DRAFT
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

export function clearAllComposerMemberBaseBranches(): void {
  if (drafts.size > 0) {
    drafts.clear()
    listeners.notify()
  }
}
