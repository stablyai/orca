import { useMemo } from 'react'
import type { AppState } from '../../../store/types'
import { useTranslate } from '../../../i18n/use-translate'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeHostResourceNotice } from '../host-connections/runtime-host-resources'
import {
  groupResourceReposByHost,
  type ResourceHostGroup,
  type ResourceHostNotice
} from './workspace-attribution/resource-host-groups'
import {
  resolveResourceFolderWorkspace,
  resolveResourceWorkspaceHost
} from './workspace-attribution/resource-workspace-host'
import type {
  MergeContext,
  UnifiedProjectGroup
} from './workspace-attribution/resource-usage-merge-types'

type HostContext = Pick<
  MergeContext,
  'worktreeById' | 'ambiguousWorktreeIds' | 'repoConnectionIdById' | 'repoRuntimeHostIdById'
>

/** The merged projects grouped by the host they run on; a fresh merge or a host joining or leaving regroups. */
export function useResourceHostGroups({
  open,
  unifiedRepos,
  runtimeHostNotices,
  runtimeEnvironments,
  sshTargetLabels,
  hostCtx
}: {
  open: boolean
  unifiedRepos: readonly UnifiedProjectGroup[]
  runtimeHostNotices: readonly RuntimeHostResourceNotice[]
  runtimeEnvironments: AppState['runtimeEnvironments']
  sshTargetLabels: AppState['sshTargetLabels']
  hostCtx: HostContext
}): ResourceHostGroup[] {
  const t = useTranslate()
  const { worktreeById, ambiguousWorktreeIds, repoConnectionIdById, repoRuntimeHostIdById } =
    hostCtx
  return useMemo(() => {
    if (!open) {
      return []
    }
    const ctx = { worktreeById, ambiguousWorktreeIds, repoConnectionIdById, repoRuntimeHostIdById }
    const notices = new Map<ExecutionHostId, ResourceHostNotice>(
      runtimeHostNotices.map((notice) => [
        toRuntimeExecutionHostId(notice.environmentId),
        { status: notice.status, reason: notice.reason }
      ])
    )
    return groupResourceReposByHost(
      unifiedRepos,
      (row) =>
        row.sampledHostId ??
        resolveResourceWorkspaceHost(
          ctx,
          row.worktreeId,
          resolveResourceFolderWorkspace(ctx, row.worktreeId)?.repoId ?? row.repoId
        ).hostId,
      (hostId) => {
        const parsed = parseExecutionHostId(hostId)
        if (parsed?.kind === 'runtime') {
          return (
            runtimeEnvironments.find((env) => env.id === parsed.environmentId)?.name ||
            parsed.environmentId
          )
        }
        if (parsed?.kind === 'ssh') {
          return sshTargetLabels.get(parsed.targetId) || parsed.targetId
        }
        return t('statusBar.hostUsage.thisComputer', 'This computer')
      },
      notices
    )
  }, [
    open,
    unifiedRepos,
    runtimeHostNotices,
    runtimeEnvironments,
    sshTargetLabels,
    worktreeById,
    ambiguousWorktreeIds,
    repoConnectionIdById,
    repoRuntimeHostIdById,
    t
  ])
}
