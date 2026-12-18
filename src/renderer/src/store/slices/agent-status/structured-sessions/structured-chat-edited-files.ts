import type { StateCreator } from 'zustand'
import {
  agentSessionEditedFilesEqual,
  normalizeAgentSessionEditedFiles,
  type AgentSessionEditedFile
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-edited-files'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  resolveWorktreeRelativePath,
  worktreeRelativePathKey
} from '../../../../../../shared/agent-status/session-uncommitted-changes'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'

export type SessionEditedFileRecord = AgentSessionEditedFile & {
  /** Renderer-local timestamp when this `(path, editedAt)` pair was first observed. */
  seenAtLocal: number
}

export type StructuredChatEditedFilesByPaneKey = Readonly<
  Record<string, readonly SessionEditedFileRecord[]>
>

/** Per-pane map of normalized worktree-relative path key → highest `editedAt` already observed clean in git. */
export type SessionCleanedEditAtByPath = Readonly<Record<string, number>>
export type SessionCleanedEditAtByPaneKey = Readonly<Record<string, SessionCleanedEditAtByPath>>

export type StructuredChatEditedFilesWrite = {
  paneKey: string
  editedFiles: readonly AgentSessionEditedFile[] | undefined
}

export type StructuredChatEditedFilesSlice = {
  structuredChatEditedFilesByPaneKey: StructuredChatEditedFilesByPaneKey
  sessionCleanedEditAtByPaneKey: SessionCleanedEditAtByPaneKey
  mergeStructuredChatTurnDiffEditedFiles: (
    paneKey: string,
    editedFiles: readonly AgentSessionEditedFile[]
  ) => void
}

function mergeRecordsPreservingSeenAt(
  existing: readonly SessionEditedFileRecord[] | undefined,
  incoming: readonly AgentSessionEditedFile[],
  now: number
): SessionEditedFileRecord[] {
  const existingSeen = new Map<string, number>()
  if (existing) {
    for (const item of existing) {
      existingSeen.set(`${item.path}\0${item.editedAt}`, item.seenAtLocal)
    }
  }
  return incoming.map((item) => ({
    path: item.path,
    editedAt: item.editedAt,
    seenAtLocal: existingSeen.get(`${item.path}\0${item.editedAt}`) ?? now
  }))
}

export function applyStructuredChatEditedFilesWrites(
  current: StructuredChatEditedFilesByPaneKey,
  writes: readonly StructuredChatEditedFilesWrite[],
  now = Date.now()
): StructuredChatEditedFilesByPaneKey {
  const replacements: [string, readonly SessionEditedFileRecord[] | null][] = []
  const staged = new Map<string, readonly SessionEditedFileRecord[] | null>()
  for (const write of writes) {
    const prev = staged.has(write.paneKey)
      ? (staged.get(write.paneKey) ?? undefined)
      : current[write.paneKey]
    const nextRaw = write.editedFiles?.length ? write.editedFiles : undefined
    if (!nextRaw) {
      if (prev !== undefined) {
        staged.set(write.paneKey, null)
      }
      continue
    }
    if (prev && agentSessionEditedFilesEqual(prev, nextRaw)) {
      continue
    }
    staged.set(write.paneKey, mergeRecordsPreservingSeenAt(prev, nextRaw, now))
  }
  if (staged.size === 0) {
    return current
  }
  for (const [paneKey, value] of staged) {
    replacements.push([paneKey, value])
  }
  return replaceRecordEntries(current, replacements)
}

export function mergeTurnDiffEditedFilesIntoRecord(
  current: StructuredChatEditedFilesByPaneKey,
  paneKey: string,
  incoming: readonly AgentSessionEditedFile[],
  now = Date.now()
): StructuredChatEditedFilesByPaneKey {
  if (!incoming.length) {
    return current
  }
  const existing = current[paneKey]
  const combined = normalizeAgentSessionEditedFiles([...(existing ?? []), ...incoming])
  if (existing && agentSessionEditedFilesEqual(existing, combined)) {
    return current
  }
  return replaceRecordEntries(current, [
    [paneKey, mergeRecordsPreservingSeenAt(existing, combined, now)]
  ])
}

/**
 * Update per-session clean watermarks after a complete `git status` read for `worktreeId`.
 * Only marks a file clean when the git status fetch started strictly AFTER the renderer first
 * observed that edit (`fetchStartedAt > seenAtLocal`), eliminating both cross-host clock skew
 * and stale in-flight status races.
 */
export function reconcileCleanedSessionEditsForWorktree(input: {
  worktreeId: string
  worktreePath: string | null | undefined
  entries: readonly GitStatusEntry[]
  fetchStartedAt: number
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree']
  agentStatusByPaneKey: AppState['agentStatusByPaneKey']
  editedFilesByPaneKey: StructuredChatEditedFilesByPaneKey
  cleanedByPaneKey: SessionCleanedEditAtByPaneKey
}): SessionCleanedEditAtByPaneKey {
  const {
    worktreeId,
    worktreePath,
    entries,
    fetchStartedAt,
    unifiedTabsByWorktree,
    agentStatusByPaneKey,
    editedFilesByPaneKey,
    cleanedByPaneKey
  } = input

  const candidatePaneKeys = new Set<string>()
  for (const tab of unifiedTabsByWorktree[worktreeId] ?? []) {
    if (isStructuredTab(tab)) {
      const paneKey = chatPaneKey(tab.entityId)
      if (editedFilesByPaneKey[paneKey]?.length) {
        candidatePaneKeys.add(paneKey)
      }
    }
  }
  if (agentStatusByPaneKey) {
    for (const [paneKey, row] of agentStatusByPaneKey.entries()) {
      if (row.worktreeId === worktreeId && editedFilesByPaneKey[paneKey]?.length) {
        candidatePaneKeys.add(paneKey)
      }
    }
  }
  if (candidatePaneKeys.size === 0) {
    return cleanedByPaneKey
  }

  const dirtyKeys = new Set<string>()
  for (const entry of entries) {
    dirtyKeys.add(worktreeRelativePathKey(entry.path, worktreePath))
    if (entry.oldPath) {
      dirtyKeys.add(worktreeRelativePathKey(entry.oldPath, worktreePath))
    }
  }

  const replacements: [string, SessionCleanedEditAtByPath | null][] = []
  for (const paneKey of candidatePaneKeys) {
    const edited = editedFilesByPaneKey[paneKey]
    if (!edited?.length) {
      continue
    }
    const existingCleaned = cleanedByPaneKey[paneKey]
    let nextCleaned: Record<string, number> | null = null
    for (const file of edited) {
      if (fetchStartedAt <= file.seenAtLocal) {
        continue
      }
      const relative = resolveWorktreeRelativePath(file.path, worktreePath)
      if (!relative) {
        continue
      }
      const key = worktreeRelativePathKey(relative, worktreePath)
      if (dirtyKeys.has(key)) {
        continue
      }
      const currentCleanedAt = (nextCleaned ?? existingCleaned)?.[key]
      if (currentCleanedAt === undefined || file.editedAt > currentCleanedAt) {
        nextCleaned ??= { ...existingCleaned }
        nextCleaned[key] = file.editedAt
      }
    }
    if (nextCleaned) {
      replacements.push([paneKey, nextCleaned])
    }
  }

  return replacements.length > 0
    ? replaceRecordEntries(cleanedByPaneKey, replacements)
    : cleanedByPaneKey
}

export function nextCleanedSessionEditsPatch(
  state: AppState,
  worktreeId: string,
  entries: readonly GitStatusEntry[],
  statusIsComplete: boolean,
  fetchStartedAt: number
): Pick<AppState, 'sessionCleanedEditAtByPaneKey'> | null {
  if (!statusIsComplete || !state.structuredChatEditedFilesByPaneKey) {
    return null
  }
  let worktreePath: string | null = null
  for (const list of Object.values(selectWorktreesByRepo(state))) {
    const found = list.find((wt) => wt.id === worktreeId)
    if (found) {
      worktreePath = found.path
      break
    }
  }
  const next = reconcileCleanedSessionEditsForWorktree({
    worktreeId,
    worktreePath,
    entries,
    fetchStartedAt,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree ?? {},
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    editedFilesByPaneKey: state.structuredChatEditedFilesByPaneKey,
    cleanedByPaneKey: state.sessionCleanedEditAtByPaneKey ?? {}
  })
  return next === state.sessionCleanedEditAtByPaneKey
    ? null
    : { sessionCleanedEditAtByPaneKey: next }
}

const pendingGitStatusFetchStartedAtByWorktree = new Map<string, number>()

export function withGitStatusFetchStartedAt(
  worktreeId: string,
  fetchStartedAt: number,
  run: () => void
): void {
  pendingGitStatusFetchStartedAtByWorktree.set(worktreeId, fetchStartedAt)
  try {
    run()
  } finally {
    if (pendingGitStatusFetchStartedAtByWorktree.get(worktreeId) === fetchStartedAt) {
      pendingGitStatusFetchStartedAtByWorktree.delete(worktreeId)
    }
  }
}

export function consumePendingGitStatusFetchStartedAt(worktreeId: string): number | undefined {
  const value = pendingGitStatusFetchStartedAtByWorktree.get(worktreeId)
  if (value !== undefined) {
    pendingGitStatusFetchStartedAtByWorktree.delete(worktreeId)
  }
  return value
}

export const createStructuredChatEditedFilesSlice: StateCreator<
  AppState,
  [],
  [],
  StructuredChatEditedFilesSlice
> = (set) => ({
  structuredChatEditedFilesByPaneKey: {},
  sessionCleanedEditAtByPaneKey: {},
  mergeStructuredChatTurnDiffEditedFiles: (paneKey, editedFiles) => {
    if (!editedFiles.length) {
      return
    }
    set((state) => {
      const next = mergeTurnDiffEditedFilesIntoRecord(
        state.structuredChatEditedFilesByPaneKey,
        paneKey,
        editedFiles
      )
      return next === state.structuredChatEditedFilesByPaneKey
        ? state
        : { structuredChatEditedFilesByPaneKey: next }
    })
  }
})
