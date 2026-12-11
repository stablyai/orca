import type {
  TaskFolderMemberMode,
  TaskFolderMemberModes
} from '../../../../../shared/project/task-folder/task-folder-types'

const overridesByProjectId = new Map<string, Record<string, string>>()
const modesByProjectId = new Map<string, TaskFolderMemberModes>()
const listeners = new Set<() => void>()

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

const EMPTY_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({})
export const EMPTY_MEMBER_MODES: Readonly<TaskFolderMemberModes> = Object.freeze({})

export function getComposerMemberModes(
  projectId: string | null | undefined
): TaskFolderMemberModes | undefined {
  return projectId ? modesByProjectId.get(projectId) : undefined
}

export function getComposerMemberOptions(projectId: string | null | undefined) {
  return {
    memberBaseBranches: getComposerMemberBaseBranches(projectId),
    memberModes: getComposerMemberModes(projectId)
  }
}

export function setComposerMemberMode(
  projectId: string,
  memberId: string,
  mode: TaskFolderMemberMode
): void {
  const next = { ...modesByProjectId.get(projectId) }
  if (mode === 'worktree') {
    delete next[memberId]
  } else {
    next[memberId] = mode
  }
  if (Object.keys(next).length === 0) {
    modesByProjectId.delete(projectId)
  } else {
    modesByProjectId.set(projectId, next)
  }
  emitChange()
}

export function getComposerMemberBaseBranchesSnapshot(
  projectId: string | null | undefined
): Readonly<Record<string, string>> {
  if (!projectId) {
    return EMPTY_OVERRIDES
  }
  return overridesByProjectId.get(projectId) ?? EMPTY_OVERRIDES
}

export function getComposerMemberBaseBranches(
  projectId: string | null | undefined
): Record<string, string> | undefined {
  if (!projectId) {
    return undefined
  }
  const entries = overridesByProjectId.get(projectId)
  if (!entries) {
    return undefined
  }
  const cleaned: Record<string, string> = {}
  for (const [memberId, value] of Object.entries(entries)) {
    const trimmed = value.trim()
    if (trimmed) {
      cleaned[memberId] = trimmed
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

export function setComposerMemberBaseBranch(
  projectId: string,
  memberId: string,
  value: string
): void {
  const existing = overridesByProjectId.get(projectId) ?? {}
  const next = { ...existing }
  const trimmed = value.trim()
  if (trimmed) {
    next[memberId] = trimmed
  } else {
    delete next[memberId]
  }
  if (Object.keys(next).length === 0) {
    overridesByProjectId.delete(projectId)
  } else {
    overridesByProjectId.set(projectId, next)
  }
  emitChange()
}

export function clearComposerMemberBaseBranches(projectId: string | null | undefined): void {
  if (projectId && overridesByProjectId.delete(projectId)) {
    emitChange()
  }
}

export function clearAllComposerMemberBaseBranches(): void {
  if (overridesByProjectId.size > 0) {
    overridesByProjectId.clear()
    emitChange()
  }
}
