import { useAppStore } from '@/store/index'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { withUiConnectTimeout } from '@/ssh/ssh-connect-ui-timeout'
import { isSshConnectInFlight, trackSshConnect } from '@/ssh/ssh-connect-in-flight'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { NeedsSetupProjectHostOption } from '../../../lib/workspace/creation/project-host-setup-options'
import { toastHostConnectFailure } from './new-workspace-composer-host-connect-failure'

/** Connects the host behind a Run on row; a failure says so in a toast. */
export async function connectRunTargetHost(option: NeedsSetupProjectHostOption): Promise<void> {
  const action = option.connectAction
  if (!action) {
    return
  }
  try {
    if (action.kind === 'ssh') {
      if (isSshConnectInFlight(action.targetId)) {
        return
      }
      await withUiConnectTimeout(
        trackSshConnect(action.targetId, window.api.ssh.connect({ targetId: action.targetId }))
      )
      return
    }
    // Why: only an explicit connect lifts the sign-in gate, so a password host can prompt.
    const response = await window.api.runtimeEnvironments.connect({
      selector: action.environmentId,
      timeoutMs: 15_000
    })
    unwrapRuntimeRpcResult<RuntimeStatus>(response)
    await useAppStore.getState().readRuntimeHostStatusSnapshots()
  } catch (error) {
    if (action.kind === 'runtime') {
      await useAppStore.getState().readRuntimeHostStatusSnapshots()
    }
    toastHostConnectFailure(action, error)
  }
}
