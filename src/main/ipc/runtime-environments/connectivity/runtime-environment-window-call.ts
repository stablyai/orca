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
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  BotSlackSetUpForAccount
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import { guardPairedSlackSetupDispatch } from '../../../connector-cloud/connector-transport'
import { observeCloudOfflineAnswer } from '../../../hosted-sandbox/cloud-offline-seam'
import { withHostAgentApiKeyEnv } from '../../../hosted-sandbox/cloud-desktop-keys'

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
  responseTimeoutMs?: number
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
  args: WindowCallArgs,
  settingsReader?: RemoteServerPolicySettingsReader,
  readDesktopConnectorAccount: () => string | null = () => null
): Promise<RuntimeRpcResponse<unknown>> {
  const slackSetup =
    args.method === BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD
      ? getCompiledSchema(BotSlackSetUpForAccount).safeParse(args.params)
      : null
  if (slackSetup && !slackSetup.success) {
    return {
      id: args.method,
      ok: false,
      error: { code: 'invalid_argument', message: 'Invalid Slack setup request.' }
    }
  }
  const environment = await resolveEnvironment(getUserDataPath(), args.selector)
  if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  if (isHostSpawnFencedForWslMoveUndo(environment.id, args.method)) {
    return wslMoveUndoSpawnFencedResponse(environment, args.method)
  }
  let callParams = slackSetup?.data ?? args.params
  let expectedPairingRevision = args.expectedEnvironmentPairingRevision
  let expectedRuntimeId = args.expectedEnvironmentRuntimeId
  if (
    args.method === 'updater.check' ||
    args.method === 'updater.download' ||
    args.method === 'updater.install'
  ) {
    const { gateDesktopUpdaterCall } = await import('./remote-server-updater-policy-gate')
    const decision = await gateDesktopUpdaterCall(
      getUserDataPath(),
      environment,
      { ...args, method: args.method },
      settingsReader
    )
    if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
      return manuallyDisconnectedResponse(environment)
    }
    if (decision.kind === 'respond') {
      return decision.response
    }
    callParams = decision.params
    expectedPairingRevision ??= environment.pairingRevision ?? environment.createdAt
    expectedRuntimeId ??= decision.validatedRuntimeId
  }
  void desktopChatCreationHistory(getUserDataPath()).recordCreate(
    environment.id,
    args.method,
    callParams
  )
  // Every renderer request to a paired host passes this account environment boundary.
  const accounts = await withWslOrcadAccountEnv({
    environmentId: environment.id,
    method: args.method,
    params: callParams,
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
      // Orca Cloud: API keys the desktop carries for this launch ride only on capable hosts.
      await withHostAgentApiKeyEnv(environment.id, args.method, accounts.params, () =>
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
      ),
      args.timeoutMs,
      expectedPairingRevision,
      rendererOrchestrationEnvelope(args.method, accounts.params, args.orchestrationRequestId),
      {
        prepareGuard: slackSetup
          ? guardPairedSlackSetupDispatch(
              slackSetup.data.expectedAccountId,
              readDesktopConnectorAccount
            )
          : undefined,
        expectedEnvironmentRuntimeId: expectedRuntimeId,
        responseTimeoutMs: args.responseTimeoutMs,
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
  // Orca Cloud: keep read-only answers for the asleep view (never served back as live).
  observeCloudOfflineAnswer(environment.id, args.method, args.params, response)
  observeWslOrcadHostResponse(environment.id, args.method, response)
  recordAnswer?.(environment, args.method, response)
  return isRuntimeEnvironmentManuallyDisconnected(environment.id)
    ? manuallyDisconnectedResponse(environment)
    : response
}
