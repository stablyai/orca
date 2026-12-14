import type { Project } from '../../../../../shared/project/project-types'
import type {
  TaskFolderMemberMode,
  TaskFolderMemberModes
} from '../../../../../shared/project/task-folder/task-folder-types'
type MemberDraft = {
  memberModes?: TaskFolderMemberModes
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
  emitChange()
}

export function getSubmittedMemberDraft(
  projectId: string | null | undefined,
  projects: readonly Project[]
): MemberDraft {
  const { memberBaseBranches, memberModes } = getComposerMemberDraft(projectId)
  const members = projects.find((project) => project.id === projectId)?.members
  const git = members?.filter((member) => member.kind === 'git') ?? []
  if (git.length < 2 || !memberModes) {
    return { memberBaseBranches }
  }
  const modes: TaskFolderMemberModes = {}
  const selectedGitMemberIds: string[] = []
  for (const member of git) {
    const mode = memberModes[member.id]
    if (mode && mode !== 'worktree') {
      modes[member.id] = mode
    }
    if (mode !== 'exclude') {
      selectedGitMemberIds.push(member.id)
    }
  }
  return Object.keys(modes).length
    ? { memberBaseBranches, memberModes: modes, selectedGitMemberIds }
    : { memberBaseBranches }
}
export function setComposerGitMembers(
  projectId: string,
  memberId: string,
  mode: TaskFolderMemberMode
): void {
  const current = getComposerMemberDraft(projectId)
  drafts.set(projectId, { ...current, memberModes: { ...current.memberModes, [memberId]: mode } })
  emitChange()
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
