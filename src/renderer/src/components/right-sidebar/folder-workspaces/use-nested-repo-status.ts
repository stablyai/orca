import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '#shared/project/source-control/multi-repo-source-control-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { useSourceControlWatchConsumer } from '@/lib/editor/external-changes/watching/source-control-watch-consumers'
import { useGitStatusFileWatchRefresh } from '../source-control/sync/git-status-file-watch-refresh'
import { useGitStatusPushSignalRefresh } from '../source-control/sync/git-status-push-signal-refresh'
import {
  createGitStatusRefreshScheduler,
  type GitStatusRefreshScheduler
} from '../source-control/sync/git-status-refresh-scheduler'
import { useGitStatusTurnCompletion } from '../source-control/sync/use-git-status-turn-completion'
import { useGitStatusWindowPresence } from '../source-control/sync/use-git-status-window-presence'
import { GIT_STATUS_CADENCE } from '../source-control/sync/use-worktree-git-status-observation'
import {
  askForFolderRead,
  mergeNestedRepoStatus,
  noNestedRepoReads,
  rootsHoldingChanges,
  selectNestedRepoReads
} from './nested-repo-status-reads'

type ShownStatus = { folderPath: string; snapshot: MultiRepoWorkspaceStatusSnapshot }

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
  const [shown, setShown] = useState<ShownStatus | null>(null)
  // A trailing read starts before React renders the one it follows.
  const latest = useRef<ShownStatus | null>(null)
  const reads = useRef(noNestedRepoReads())
  const schedulerRef = useRef<GitStatusRefreshScheduler | null>(null)
  /** The same scheduler for callers that know no repository: they read the folder, or on focus what git moved. */
  const folderSchedulerRef = useRef<GitStatusRefreshScheduler | null>(null)
  const readScope = isLocalFolder ? JSON.stringify([folderPath, taskFolderMembers]) : null
  const snapshotOf = (status: ShownStatus | null): MultiRepoWorkspaceStatusSnapshot | null =>
    isLocalFolder && status?.folderPath === folderPath ? status.snapshot : null
  const readStatus = useEffectEvent(async (signal: AbortSignal): Promise<void> => {
    const before = snapshotOf(latest.current)
    const selection = selectNestedRepoReads(reads.current, before)
    const isFullRead = reads.current.folder === 'all'
    reads.current = noNestedRepoReads()
    if (!selection) {
      return
    }
    const result = await window.api.projects
      .getMultiRepoStatus({
        workspaceRoot: folderPath,
        explicitMembers: taskFolderMembers,
        discoverNested: true,
        selection
      })
      .catch(() => null)
    if (signal.aborted) {
      return
    }
    if (!result) {
      // After an automatic read the shown list stays; the next signal reads what this one missed.
      askForFolderRead(reads.current)
      if (isFullRead) {
        latest.current = null
        setShown(null)
      }
      return
    }
    const snapshot = mergeNestedRepoStatus(before, selection, result)
    if (snapshot !== before) {
      latest.current = { folderPath, snapshot }
      setShown(latest.current)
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
    reads.current = { ...noNestedRepoReads(), folder: 'all' }
    schedulerRef.current = scheduler
    folderSchedulerRef.current = {
      ...scheduler,
      signal: () => {
        askForFolderRead(reads.current)
        scheduler.signal()
      },
      refreshNow: (options) => {
        askForFolderRead(reads.current)
        scheduler.refreshNow(options)
      },
      retime: () => {
        reads.current.movedGitState = true
        scheduler.signal()
      }
    }
    if (isWindowVisible()) {
      scheduler.refreshNow()
    }
    return () => {
      schedulerRef.current = null
      folderSchedulerRef.current = null
      scheduler.dispose()
    }
  }, [readScope])
  // No poll scope: reading every repository on a timer costs one Git process each.
  useGitStatusWindowPresence(folderSchedulerRef, isLocalFolder, null)

  const worktreeId = folderWorkspaceKey(id)
  useGitStatusTurnCompletion(
    LOCAL,
    LOCAL_EXECUTION_HOST_ID,
    worktreeId,
    isLocalFolder,
    folderSchedulerRef
  )
  // A commit typed in a terminal writes only inside .git, which the file watch leaves out.
  const readMovedGitState = useCallback(() => folderSchedulerRef.current?.retime(), [])
  useGitStatusPushSignalRefresh({
    activeExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeRepoId: null,
    activeWorktreeId: worktreeId,
    activeWorktreePath: null,
    enabled: isLocalFolder,
    fetchStatus: readMovedGitState
  })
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
  const readChangedRepositories = (changes: readonly FsChangedPayload[]): void => {
    const roots = rootsHoldingChanges(changes, snapshotOf(latest.current))
    if (!roots) {
      folderSchedulerRef.current?.signal()
      return
    }
    roots.forEach((root) => reads.current.changedRoots.add(root))
    schedulerRef.current?.signal()
  }
  useGitStatusFileWatchRefresh({
    activeConnectionId: null,
    activeRepoSupportsGit: true,
    activeWorktreeId: worktreeId,
    enabled: isLocalFolder,
    fetchStatus: readChangedRepositories,
    gitStatusHugeByWorktree: undefined,
    interactiveConsumerVisible: true,
    isConnectionReady: () => true,
    ownerScoped: true,
    runtimeEnvironmentId: null,
    worktreePath: folderPath
  })
  const handledTick = useRef(refreshTick)
  useEffect(() => {
    if (handledTick.current !== refreshTick) {
      handledTick.current = refreshTick
      reads.current.folder = 'all'
      schedulerRef.current?.refreshNow({ bypassPacing: true })
    }
  }, [refreshTick])

  return snapshotOf(shown)
}
