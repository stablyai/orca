import type { AgentSessionLastTurn } from './agent-session-last-turn'

export type AgentSessionEditedFile = {
  /** File path as recorded by the tool/diff (relative or host-absolute). */
  path: string
  /** Latest timestamp (ms epoch) when this session landed an edit to `path`. */
  editedAt: number
}

/** Optional list-level summaries cached on `AgentSessionRecord` so sidebars skip opening history. */
export type AgentSessionSavedListFields = {
  lastTurn?: AgentSessionLastTurn
  editedFiles?: AgentSessionEditedFile[]
}

export const AGENT_SESSION_EDITED_FILES_MAX = 128
export const AGENT_SESSION_EDITED_FILE_PATH_MAX = 1024

export function isAgentSessionEditedFile(value: unknown): value is AgentSessionEditedFile {
  if (typeof value !== 'object' || value === null || !('path' in value) || !('editedAt' in value)) {
    return false
  }
  return (
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= AGENT_SESSION_EDITED_FILE_PATH_MAX &&
    typeof value.editedAt === 'number' &&
    Number.isSafeInteger(value.editedAt) &&
    value.editedAt >= 0
  )
}

/** Optional metadata must never make a conversation record unreadable. */
export function isAgentSessionEditedFiles(value: unknown): value is AgentSessionEditedFile[] {
  return (
    Array.isArray(value) &&
    value.length <= AGENT_SESSION_EDITED_FILES_MAX &&
    value.every(isAgentSessionEditedFile)
  )
}

/** Deduplicate by path keeping the newest `editedAt`, ordered newest-first and capped. */
export function normalizeAgentSessionEditedFiles(
  entries: readonly AgentSessionEditedFile[]
): AgentSessionEditedFile[] {
  const byPath = new Map<string, number>()
  for (const entry of entries) {
    const path = entry.path.trim()
    if (!path || path.length > AGENT_SESSION_EDITED_FILE_PATH_MAX) {
      continue
    }
    const editedAt =
      Number.isSafeInteger(entry.editedAt) && entry.editedAt >= 0 ? entry.editedAt : 0
    const existing = byPath.get(path)
    if (existing === undefined || editedAt > existing) {
      byPath.set(path, editedAt)
    }
  }
  return [...byPath.entries()]
    .map(([path, editedAt]) => ({ path, editedAt }))
    .sort((a, b) => b.editedAt - a.editedAt || a.path.localeCompare(b.path))
    .slice(0, AGENT_SESSION_EDITED_FILES_MAX)
}

export function agentSessionEditedFilesEqual(
  left: readonly AgentSessionEditedFile[] | undefined,
  right: readonly AgentSessionEditedFile[] | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right || left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]!.path !== right[i]!.path || left[i]!.editedAt !== right[i]!.editedAt) {
      return false
    }
  }
  return true
}
