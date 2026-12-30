import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '#shared/project/source-control/multi-repo-source-control-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useSourceControlWatchConsumer } from '@/lib/editor/external-changes/watching/source-control-watch-consumers'
import { useGitStatusFileWatchRefresh } from '../source-control/sync/git-status-file-watch-refresh'
import {
  createGitStatusRefreshScheduler,
  type GitStatusRefreshScheduler
} from '../source-control/sync/git-status-refresh-scheduler'
import { useGitStatusTurnCompletion } from '../source-control/sync/use-git-status-turn-completion'
import { useGitStatusWindowPresence } from '../source-control/sync/use-git-status-window-presence'
import { GIT_STATUS_CADENCE } from '../source-control/sync/use-worktree-git-status-observation'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

/** The Git status of every repository in a local folder, read again when files in it change or an agent finishes. */
export function useNestedRepoStatus(
  folderWorkspace: FolderWorkspace,
  refreshTick: number
): MultiRepoWorkspaceStatusSnapshot | null {
  const { id, folderPath, taskFolderMembers } = folderWorkspace
  const isLocalFolder =
    !folderWorkspace.connectionId &&
    (!folderWorkspace.executionHostId ||
      folderWorkspace.executionHostId === LOCAL_EXECUTION_HOST_ID)
  const [read, setRead] = useState<{
    folderPath: string
    snapshot: MultiRepoWorkspaceStatusSnapshot | null
  } | null>(null)
  const schedulerRef = useRef<GitStatusRefreshScheduler | null>(null)
  const readScope = isLocalFolder ? JSON.stringify([folderPath, taskFolderMembers]) : null
  const readStatus = useEffectEvent(async (signal: AbortSignal): Promise<void> => {
    const snapshot = await window.api.projects
      .getMultiRepoStatus({
        workspaceRoot: folderPath,
        explicitMembers: taskFolderMembers,
        discoverNested: true
      })
      .catch(() => null)
    if (!signal.aborted) {
      // A later read that fails keeps the list already shown.
      setRead((shown) =>
        snapshot || shown?.folderPath !== folderPath ? { folderPath, snapshot } : shown
      )
    }
  })

  useEffect(() => {
    if (!readScope) {
      return
    }
    const scheduler = createGitStatusRefreshScheduler(
      ({ signal }) => readStatus(signal),
      GIT_STATUS_CADENCE
    )
    schedulerRef.current = scheduler
    return () => {
      schedulerRef.current = null
      scheduler.dispose()
    }
  }, [readScope])
  useGitStatusWindowPresence(schedulerRef, isLocalFolder, readScope)

  const worktreeId = folderWorkspaceKey(id)
  // A commit writes only inside .git, which the file watch leaves out.
  useGitStatusTurnCompletion(
    LOCAL,
    LOCAL_EXECUTION_HOST_ID,
    worktreeId,
    isLocalFolder,
    schedulerRef
  )
  useSourceControlWatchConsumer(
    `nested-repos:${worktreeId}`,
    isLocalFolder
      ? {
          worktreeId,
          worktreePath: folderPath,
          connectionId: undefined,
          runtimeEnvironmentId: null
        }
      : null
  )
  const signalChange = useCallback(() => schedulerRef.current?.signal(), [])
  useGitStatusFileWatchRefresh({
    activeConnectionId: null,
    activeRepoSupportsGit: true,
    activeWorktreeId: worktreeId,
    enabled: isLocalFolder,
    fetchStatus: signalChange,
    gitStatusHugeByWorktree: undefined,
    interactiveConsumerVisible: true,
    isConnectionReady: () => true,
    ownerScoped: true,
    runtimeEnvironmentId: null,
    worktreePath: folderPath
  })
  useEffect(() => {
    if (refreshTick > 0) {
      schedulerRef.current?.refreshNow({ bypassPacing: true })
    }
  }, [refreshTick])

  return isLocalFolder && read?.folderPath === folderPath ? read.snapshot : null
}
