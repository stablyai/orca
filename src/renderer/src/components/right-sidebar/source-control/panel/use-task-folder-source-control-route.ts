import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import {
  taskFolderSourceControlTarget,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { GIT_TASK_FOLDER_SOURCE_CONTROL_CAPABILITY } from '../../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type TaskFolderSourceControlRouteState = {
  /** Where the unified panel's calls go; null hides the panel. */
  route: TaskFolderSourceControlRoute | null
  /** Shown instead of the panel when the workspace's host runs an Orca without the RPCs. */
  updateHostMessage: string | null
  /** The host's support is not known yet, so neither the panel nor a fallback message shows. */
  pending: boolean
}

/** Route a Task Folder's unified Source Control to the host that owns its checkouts; `null` is no Task Folder. */
export function useTaskFolderSourceControlRoute(
  taskFolder: { worktreeId: string; hostId: ExecutionHostId | null | undefined } | null
): TaskFolderSourceControlRouteState {
  const t = useTranslate()
  const worktreeId = taskFolder?.worktreeId ?? null
  const hostId = taskFolder?.hostId
  const target = useMemo(
    () => (worktreeId === null ? null : taskFolderSourceControlTarget(hostId)),
    [hostId, worktreeId]
  )
  // Local Task Folders use this app's IPC, so only a server's runtime is asked about support.
  const capability = useStructuredAgentSessionHostCapabilityState(
    target?.kind === 'environment' ? target : null,
    GIT_TASK_FOLDER_SOURCE_CONTROL_CAPABILITY
  )
  const hostLabel = useAppStore((state) =>
    target?.kind === 'environment' && hostId
      ? selectExecutionHostDisplayLabel(state, hostId, { t })
      : null
  )
  const route = useMemo(
    () => (target && worktreeId !== null ? { target, worktreeId } : null),
    [target, worktreeId]
  )
  if (!route) {
    return { route: null, updateHostMessage: null, pending: false }
  }
  // Hold calls until support is proven: an older host would answer them with method-not-found.
  if (route.target.kind === 'environment' && capability === 'unknown') {
    return { route: null, updateHostMessage: null, pending: true }
  }
  if (route.target.kind === 'environment' && capability === 'unsupported') {
    return {
      route: null,
      pending: false,
      updateHostMessage: t(
        'sourceControl.multiRepo.updateHost',
        "Update Orca on {{host}} to see this Task Folder's repositories here",
        { host: hostLabel ?? t('gitGraph.thisHost', 'this host') }
      )
    }
  }
  return { route, updateHostMessage: null, pending: false }
}
