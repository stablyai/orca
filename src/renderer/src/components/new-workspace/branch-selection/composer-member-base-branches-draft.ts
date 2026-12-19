export type MemberDraft = {
  expanded?: boolean
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
}

const drafts = new Map<string, MemberDraft>()
const listeners = new Set<() => void>()
const EMPTY_DRAFT: MemberDraft = Object.freeze({})

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeComposerMemberBaseBranches(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getComposerMemberDraft(projectId: string | null | undefined): MemberDraft {
  return (projectId && drafts.get(projectId)) || EMPTY_DRAFT
}

export function setComposerMemberDraft(projectId: string, draft: MemberDraft): void {
  drafts.set(projectId, draft)
  emitChange()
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
  setComposerMemberDraft(projectId, { ...current, memberBaseBranches: next })
}

export function setComposerGitMembers(projectId: string, selectedGitMemberIds: string[]): void {
  const current = getComposerMemberDraft(projectId)
  setComposerMemberDraft(projectId, { ...current, selectedGitMemberIds })
}

export function clearComposerMemberBaseBranches(projectId: string | null | undefined): void {
  if (projectId && drafts.delete(projectId)) {
    emitChange()
  }
}

export function clearAllComposerMemberBaseBranches(): void {
  if (drafts.size > 0) {
    drafts.clear()
    emitChange()
  }
}
