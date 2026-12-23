// A window's call to a paired host, once no share answered it first.
import { agentCreateFailureStatus } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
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
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  BotSlackSetUpForAccount
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import { guardPairedSlackSetupDispatch } from '../../../connector-cloud/connector-transport'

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
  const isTerminalCreate =
    args.method === 'terminal.createAgentSession' || args.method === 'session.tabs.createTerminal'
  const create = isTerminalCreate ? { dispatched: false } : undefined
  try {
    return await runWindowCall(
      getUserDataPath,
      recordAnswer,
      args,
      settingsReader,
      readDesktopConnectorAccount,
      create
    )
  } catch (error) {
    // Environment resolution and account preparation can reject before any frame is sent.
    if (!create || create.dispatched || (error instanceof Error && error.name === 'AbortError')) {
      throw error
    }
    return {
      id: args.method,
      ok: false,
      error: {
        code: 'runtime_error',
        message: error instanceof Error ? error.message : String(error),
        data: { notDispatched: true }
      }
    }
  }
}

async function runWindowCall(
  getUserDataPath: () => string,
  recordAnswer: RecordRuntimeEnvironmentAnswer | undefined,
  args: WindowCallArgs,
  settingsReader: RemoteServerPolicySettingsReader | undefined,
  readDesktopConnectorAccount: () => string | null,
  create: { dispatched: boolean } | undefined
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
    return manuallyDisconnectedResponse(environment, create ? 'not-dispatched' : undefined)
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
      accounts.params,
      args.timeoutMs,
      expectedPairingRevision,
      rendererOrchestrationEnvelope(args.method, accounts.params, args.orchestrationRequestId),
      {
        onDispatched: create
          ? () => {
              create.dispatched = true
            }
          : undefined,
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
      if (create) {
        // A client-side failure after dispatch cannot prove that the host refused the create.
        failure.error.data = create.dispatched
          ? { createUnconfirmed: true }
          : { notDispatched: true }
      }
      return failure
    }
    throw error
  }
  observeWslOrcadHostResponse(environment.id, args.method, response)
  recordAnswer?.(environment, args.method, response)
  if (!isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
    return response
  }
  // A one-shot request can finish after disconnect. Do not expose the stale host's payload.
  if (!create) {
    return manuallyDisconnectedResponse(environment)
  }
  return manuallyDisconnectedResponse(
    environment,
    response.ok ? 'unconfirmed' : agentCreateFailureStatus(response.error)
  )
}
