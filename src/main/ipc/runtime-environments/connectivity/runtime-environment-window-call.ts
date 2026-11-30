// A window's call to a paired host, once no share answered it first.
import {
  manuallyDisconnectedResponse,
  runtimeEnvironmentCallFailure
} from '../requests/runtime-environment-call-failure'
import { desktopChatCreationHistory } from '../../../runtime/client/navigation/desktop-chat-creation-history'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isRuntimeEnvironmentManuallyDisconnected } from './runtime-environment-manual-disconnect'
import {
  callPairedRuntimeEnvironment,
  callRuntimeEnvironment
} from '../requests/runtime-environment-transport-routing'
import { rendererOrchestrationEnvelope } from '../connections/runtime-environment-shared-control-envelope'
import { withWslOrcadAccountEnv } from '../../../wsl/orcad/wsl-orcad-account-env'
import {
  observeWslOrcadHostResponse,
  wslOrcadHostSupports
} from '../../../wsl/orcad/wsl-orcad-host-environments'
import {
  isHostSpawnFencedForWslMoveUndo,
  wslMoveUndoSpawnFencedResponse
} from '../../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-undo-spawn-fence'

export type RecordRuntimeEnvironmentAnswer = (
  environment: Awaited<ReturnType<typeof resolveEnvironment>>,
  method: string,
  response: RuntimeRpcResponse<unknown>
) => void

export type WindowCallArgs = {
  selector: string
  method: string
  params?: unknown
  timeoutMs?: number
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
  background?: boolean
  wake?: boolean
  /** An orchestration write's retry key, as local IPC's `orchestration.requestId`. */
  orchestrationRequestId?: string
}

export async function callFromWindow(
  getUserDataPath: () => string,
  recordAnswer: RecordRuntimeEnvironmentAnswer | undefined,
  args: WindowCallArgs
): Promise<RuntimeRpcResponse<unknown>> {
  const environment = await resolveEnvironment(getUserDataPath(), args.selector)
  if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  if (isHostSpawnFencedForWslMoveUndo(environment.id, args.method)) {
    return wslMoveUndoSpawnFencedResponse(environment, args.method)
  }
  void desktopChatCreationHistory(getUserDataPath()).recordCreate(
    environment.id,
    args.method,
    args.params
  )
  // Every renderer request to a paired host passes this account environment boundary.
  const accounts = await withWslOrcadAccountEnv({
    environmentId: environment.id,
    method: args.method,
    params: args.params,
    hostSupports: (capability) =>
      wslOrcadHostSupports(environment.id, capability, () =>
        callRuntimeEnvironment(
          getUserDataPath(),
          environment.id,
          'status.get',
          undefined,
          undefined,
          undefined,
          undefined,
          { wake: args.wake === true }
        )
      )
  })
  if (!accounts.ok) {
    return {
      id: args.method,
      ok: false,
      error: { code: 'account_preparation_failed', message: accounts.message },
      _meta: { runtimeId: environment.runtimeId }
    }
  }
  let response: RuntimeRpcResponse<unknown>
  try {
    response = await callPairedRuntimeEnvironment(
      getUserDataPath(),
      environment.id,
      args.method,
      accounts.params,
      args.timeoutMs,
      args.expectedEnvironmentPairingRevision,
      rendererOrchestrationEnvelope(args.method, accounts.params, args.orchestrationRequestId),
      {
        expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
        background: args.background === true,
        wake: args.wake === true
      }
    )
  } catch (error) {
    const failure = runtimeEnvironmentCallFailure(environment, args.method, error)
    if (failure) {
      return failure
    }
    throw error
  }
  observeWslOrcadHostResponse(environment.id, args.method, response)
  recordAnswer?.(environment, args.method, response)
  return isRuntimeEnvironmentManuallyDisconnected(environment.id)
    ? manuallyDisconnectedResponse(environment)
    : response
}
