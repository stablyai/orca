import { toast } from 'sonner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  refreshRuntimeProjectWorktreesAndLineage,
  withRuntimeSidebarRepos
} from '@/hooks/ipc-events/workspace-catalog/runtime-project-refresh-scheduler'
import { translate } from '@/i18n/i18n'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '../../../store/index'

export async function connectRuntimeEnvironmentAndRecordStatus(
  environmentId: string,
  timeoutMs: number
): Promise<boolean> {
  const setStatus = useAppStore.getState().setRuntimeEnvironmentStatus
  try {
    const response = await window.api.runtimeEnvironments.connect({
      selector: environmentId,
      timeoutMs
    })
    const status = unwrapRuntimeRpcResult<RuntimeStatus>(response)
    setStatus(environmentId, { status, checkedAt: Date.now() })
    return true
  } catch {
    setStatus(environmentId, { status: null, checkedAt: Date.now() })
    return false
  }
}

export async function connectRuntimeHostForNavigation(args: {
  environmentId: string
  refreshStatus: (environmentId: string, timeoutMs: number) => Promise<boolean>
  fetchRepos: (
    environmentId: string,
    onDeferredIcons: (restore: () => Promise<void>) => void
  ) => Promise<{ id: string }[]>
  fetchWorktrees: (
    repoId: string,
    options: { executionHostId: ExecutionHostId; suppressRemoteLineageRefresh: true }
  ) => Promise<unknown>
  fetchLineage: (options: { executionHostId: ExecutionHostId }) => Promise<unknown>
}): Promise<boolean> {
  if (!(await args.refreshStatus(args.environmentId, 5_000))) {
    return false
  }
  await withRuntimeSidebarRepos(args.environmentId, args.fetchRepos, (repos) =>
    refreshRuntimeProjectWorktreesAndLineage(
      args.environmentId,
      repos,
      args.fetchWorktrees,
      args.fetchLineage
    )
  )
  return true
}

/**
 * The status bar's Connect for a paired host; also the chat's Reconnect when its host is offline
 * and a stopped WSL host’s Start, which passes its own failure message.
 */
export async function connectRuntimeHostAndReloadProjects(
  environmentId: string,
  /** Null: the caller tells the failure itself. */
  failureMessage?: string | null
): Promise<boolean> {
  const store = useAppStore.getState()
  const reachable = await connectRuntimeHostForNavigation({
    environmentId,
    refreshStatus: connectRuntimeEnvironmentAndRecordStatus,
    fetchRepos: store.fetchRuntimeEnvironmentRepos,
    fetchWorktrees: store.fetchWorktrees,
    fetchLineage: store.fetchWorktreeLineage
  })
  if (!reachable && failureMessage !== null) {
    toast.error(
      failureMessage ??
        translate(
          'auto.components.status.bar.SshStatusSegment.runtime_connect_unavailable',
          'Remote host is not reachable'
        )
    )
  }
  return reachable
}
