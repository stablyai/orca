import { useMemo } from 'react'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import {
  aggregateWorktreeSessionsUncommittedChanges,
  matchSessionUncommittedChanges,
  type SessionUncommittedChanges,
  type WorktreeSessionsUncommittedSummary
} from '../../../../../../shared/agent-status/session-uncommitted-changes'
import type {
  SessionCleanedEditAtByPath,
  SessionEditedFileRecord
} from '@/store/slices/agent-status/structured-sessions/structured-chat-edited-files'

/**
 * Resolve unhandled uncommitted files for a single session pane.
 * Uses keyed `useAppStoreEntry` subscriptions and pauses git-status observation for sessions
 * that have never edited files so read-only rows incur zero re-renders on git refreshes.
 */
export function useSessionUncommittedChanges(
  paneKey: string | null,
  worktreeId: string | null
): SessionUncommittedChanges | null {
  const editedFiles = useAppStoreEntry('structuredChatEditedFilesByPaneKey', paneKey)
  const hasEdits = Boolean(editedFiles?.length)
  const cleanedAtByPath = useAppStoreEntry(
    'sessionCleanedEditAtByPaneKey',
    hasEdits ? paneKey : null
  )
  const gitStatusEntries = useAppStoreEntry('gitStatusByWorktree', hasEdits ? worktreeId : null)
  const worktree = useWorktreeById(hasEdits ? worktreeId : null)
  const worktreePath = worktree?.path ?? null

  return useMemo(() => {
    if (!hasEdits || !gitStatusEntries?.length) {
      return null
    }
    return matchSessionUncommittedChanges({
      editedFiles,
      worktreePath,
      gitStatusEntries,
      observedCleanEditAtByPath: cleanedAtByPath
    })
  }, [cleanedAtByPath, editedFiles, gitStatusEntries, hasEdits, worktreePath])
}

const EMPTY_EDITED_FILES_LIST: readonly (readonly SessionEditedFileRecord[] | undefined)[] = []
const EMPTY_CLEANED_MAPS_LIST: readonly (SessionCleanedEditAtByPath | undefined)[] = []

/**
 * Roll up unhandled uncommitted changes across all root sessions in a worktree (for collapsed
 * worktree agent mark stacks). Subscribes to `gitStatusByWorktree` via a single keyed entry.
 */
export function useWorktreeSessionsUncommittedChanges(
  worktreeId: string,
  paneKeys: readonly string[],
  enabled = true
): WorktreeSessionsUncommittedSummary | null {
  const active = enabled && paneKeys.length > 0
  const gitStatusEntries = useAppStoreEntry('gitStatusByWorktree', active ? worktreeId : null)
  const hasDirtyFiles = Boolean(gitStatusEntries?.length)
  const worktree = useWorktreeById(active && hasDirtyFiles ? worktreeId : null)
  const worktreePath = worktree?.path ?? null

  const editedFilesList = useAppStoreFieldsWhen(
    active && hasDirtyFiles,
    ['structuredChatEditedFilesByPaneKey'],
    useShallow((s) => paneKeys.map((paneKey) => s.structuredChatEditedFilesByPaneKey[paneKey])),
    EMPTY_EDITED_FILES_LIST
  )
  const hasAnyEditedFiles = editedFilesList.some((files) => Boolean(files?.length))
  const cleanedMapsList = useAppStoreFieldsWhen(
    active && hasDirtyFiles && hasAnyEditedFiles,
    ['sessionCleanedEditAtByPaneKey'],
    useShallow((s) => paneKeys.map((paneKey) => s.sessionCleanedEditAtByPaneKey[paneKey])),
    EMPTY_CLEANED_MAPS_LIST
  )

  return useMemo(() => {
    if (!active || !hasDirtyFiles || !hasAnyEditedFiles) {
      return null
    }
    const perSession: (SessionUncommittedChanges | null)[] = []
    for (let i = 0; i < editedFilesList.length; i += 1) {
      const editedFiles = editedFilesList[i]
      if (!editedFiles?.length) {
        continue
      }
      perSession.push(
        matchSessionUncommittedChanges({
          editedFiles,
          worktreePath,
          gitStatusEntries,
          observedCleanEditAtByPath: cleanedMapsList[i]
        })
      )
    }
    return aggregateWorktreeSessionsUncommittedChanges(perSession, worktreePath)
  }, [
    active,
    cleanedMapsList,
    editedFilesList,
    gitStatusEntries,
    hasAnyEditedFiles,
    hasDirtyFiles,
    worktreePath
  ])
}
