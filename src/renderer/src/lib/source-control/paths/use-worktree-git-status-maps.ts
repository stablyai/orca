import { useMemo } from 'react'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { buildFolderStatusMap, buildStatusMap } from '#shared/git/status/git-path-decoration'

const NO_GIT_STATUS_ENTRIES: GitStatusEntry[] = []

function useWorktreeGitStatusRows(
  worktreeId: string | null,
  enabled: boolean
): { entries: GitStatusEntry[]; ignoreCase: boolean } {
  const activeId = enabled ? worktreeId : null
  const entries = useAppStoreKey('gitStatusByWorktree', (gitStatusByWorktree) =>
    activeId ? (gitStatusByWorktree[activeId] ?? NO_GIT_STATUS_ENTRIES) : NO_GIT_STATUS_ENTRIES
  )
  const ignoreCase = useAppStoreEntry('gitStatusIgnoreCaseByWorktree', activeId) === true
  return { entries, ignoreCase }
}

export function useWorktreeGitStatusMap(
  worktreeId: string | null,
  enabled: boolean
): ReturnType<typeof buildStatusMap> {
  const { entries, ignoreCase } = useWorktreeGitStatusRows(worktreeId, enabled)
  return useMemo(() => buildStatusMap(entries, ignoreCase), [entries, ignoreCase])
}

export function useWorktreeGitStatusMaps(
  worktreeId: string | null,
  enabled: boolean
): {
  entries: GitStatusEntry[]
  ignoreCase: boolean
  statusByRelativePath: ReturnType<typeof buildStatusMap>
  folderStatusByRelativePath: ReturnType<typeof buildFolderStatusMap>
} {
  const { entries, ignoreCase } = useWorktreeGitStatusRows(worktreeId, enabled)
  const statusByRelativePath = useMemo(
    () => buildStatusMap(entries, ignoreCase),
    [entries, ignoreCase]
  )
  const folderStatusByRelativePath = useMemo(
    () => buildFolderStatusMap(entries, ignoreCase),
    [entries, ignoreCase]
  )
  return { entries, ignoreCase, statusByRelativePath, folderStatusByRelativePath }
}
