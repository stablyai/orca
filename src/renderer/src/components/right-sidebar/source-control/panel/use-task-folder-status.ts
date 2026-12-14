import { useCallback, useEffect, useRef, useState } from 'react'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import {
  getTaskFolderStatus,
  isUnknownTaskFolderMethodError,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

/** Why the last read failed: an Orca too old to serve it, or the host's own reason. */
export type TaskFolderStatusFailure = { kind: 'outdated-host' } | { kind: 'failed'; reason: string }

/** The Task Folder's repositories; a failed read keeps the last snapshot, labeled, instead of looking clean. */
export function useTaskFolderStatus(
  route: TaskFolderSourceControlRoute,
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[]
) {
  const [snapshot, setSnapshot] = useState<MultiRepoWorkspaceStatusSnapshot | null>(null)
  const [failure, setFailure] = useState<TaskFolderStatusFailure | null>(null)
  const loadSeqRef = useRef(0)

  const loadStatus = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current
    try {
      const next = await getTaskFolderStatus(route, { workspaceRoot: taskFolderRoot, members })
      if (loadSeqRef.current === seq) {
        setSnapshot(next)
        setFailure(null)
      }
    } catch (error) {
      if (loadSeqRef.current === seq) {
        setFailure(
          isUnknownTaskFolderMethodError(error)
            ? { kind: 'outdated-host' }
            : { kind: 'failed', reason: readIpcErrorDetail(error) ?? String(error) }
        )
      }
    }
  }, [route, taskFolderRoot, members])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  return { snapshot, failure, loadStatus }
}
