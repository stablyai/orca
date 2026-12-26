import { toast } from 'sonner'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import { translate } from '@/i18n/i18n'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { toastSetAsideOffer } from '@/runtime/hosts/wsl/wsl-host-set-aside-toast'
import { useAppStore } from '@/store/index'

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

/**
 * The status bar's Connect for a paired host; also the chat's Reconnect when its host is offline
 * and a stopped WSL host’s Start, which passes its own failure message.
 */
export async function connectRuntimeHostAndReloadProjects(
  environmentId: string,
  /** Null: the caller tells the failure itself. A function decides once the connect has failed. */
  failure?: string | null | (() => string | null)
): Promise<boolean> {
  const reachable = await connectRuntimeEnvironmentAndRecordStatus(environmentId, 5_000)
  if (reachable) {
    await refreshRuntimeSidebar(environmentId)
    return true
  }
  const failureMessage = typeof failure === 'function' ? failure() : failure
  if (failureMessage !== null && !toastSetAsideOffer(environmentId)) {
    toast.error(
      failureMessage ??
        translate(
          'auto.components.status.bar.SshStatusSegment.runtime_connect_unavailable',
          'Remote host is not reachable'
        )
    )
  }
  return false
}
