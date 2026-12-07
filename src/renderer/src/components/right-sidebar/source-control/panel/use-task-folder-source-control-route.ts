import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import {
  taskFolderSourceControlTarget,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { GIT_TASK_FOLDER_SOURCE_CONTROL_CAPABILITY } from '../../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type TaskFolderSourceControlRouteState = {
  /** Where the unified panel's calls go; null hides the panel. */
  route: TaskFolderSourceControlRoute | null
  /** Shown instead of the panel when the workspace's host runs an Orca without the RPCs. */
  updateHostMessage: string | null
  /** The host's support is not known yet, so neither the panel nor a fallback message shows. */
  pending: boolean
  hostLabel: string | null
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
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  // Local Task Folders use this app's IPC, so only a server's runtime is asked about support.
  const capability = useStructuredAgentSessionHostCapabilityState(
    environmentId === null ? null : target,
    GIT_TASK_FOLDER_SOURCE_CONTROL_CAPABILITY
  )
  // A host that was checked and did not answer can't prove support; its calls then fail visibly.
  const hostUnreachable = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry) => entry !== undefined && lastVerifiedRuntimeStatus(entry) === null
  )
  const hostLabel = useAppStore((state) =>
    environmentId !== null && hostId ? selectExecutionHostDisplayLabel(state, hostId, { t }) : null
  )
  const route = useMemo(
    () => (target && worktreeId !== null ? { target, worktreeId } : null),
    [target, worktreeId]
  )
  const none = { route: null, updateHostMessage: null, pending: false, hostLabel }
  if (!route) {
    return none
  }
  // Hold calls until support is proven: an older host would answer them with method-not-found.
  if (environmentId !== null && capability === 'unknown' && !hostUnreachable) {
    return { ...none, pending: true }
  }
  if (environmentId !== null && capability === 'unsupported') {
    return {
      ...none,
      updateHostMessage: t(
        'sourceControl.multiRepo.updateHost',
        "Update Orca on {{host}} to see this Task Folder's repositories here",
        { host: hostLabel ?? t('gitGraph.thisHost', 'this host') }
      )
    }
  }
  return { ...none, route }
}
