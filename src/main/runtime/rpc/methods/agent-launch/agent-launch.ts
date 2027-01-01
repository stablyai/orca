/** Capability-gated surface routing; callers must inspect outcome.kind and receipt for fallback reasons.
 * Keep worktree.create's PTY/handle contract for older clients.
 * operationId adds durable at-most-once execution and recorded replay; unknown outcomes refuse, while stranded-surface recovery remains separate. */
import {
  AGENT_COPY_DISABLED_MESSAGE,
  agentCopyIdFromLaunchOptions,
  findAgentCopy
} from '#shared/agent-launch/catalog/agent-copies'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { agentLaunchFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { AgentLaunchTabClosedError } from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import { computeAgentLaunchFingerprint } from '../../../../../shared/agent-launch/contracts/agent-launch-operation'
import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { agentSessionOperationKey } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { executeAgentLaunch } from '../../../../agent-launch/agent-launch-executor'
import { AgentLaunchSurfaceUnavailableError } from '../../../../agent-launch/agent-launch-surface-refusal'
import { WslBridgeOfflineError } from '../../../../wsl/host-lifecycle/wsl-bridge-offline'
import {
  trackTerminalSpawnDispatch,
  trackWorktreeCreateRefusal
} from '../../../../agent-launch/agent-launch-not-started'
import type { RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { pluginAgentLaunchPolicy, type HostLaunchContext } from './agent-launch-host-context'
import {
  admitAgentLaunchOperation,
  agentLaunchOperationCallerKey,
  type ReplaySafeLaunch
} from './agent-launch-replay'
import {
  AgentLaunchExecutionError,
  agentLaunchRefusalError,
  agentLaunchReplayAnswer,
  agentLaunchTabClosedAnswer,
  settleLaunchWhoseTabWasClosed,
  settleQuietly,
  withEarlyTab
} from './agent-launch-execution-outcome'
import {
  AgentLaunch,
  AgentLaunchReplay,
  type AgentLaunchParams
} from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { refuseCommandLaunchInMissingFolder } from './agent-launch-missing-folder'
import { refuseAgentLaunchInStoppedDistro } from './agent-launch-stopped-distro'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { prepareAgentHandoffCard } from './agent-launch-handoff-card'
import {
  agentLaunchFailureCode,
  launchFailureWithoutEffectsCode
} from './agent-launch-failure-code'
import {
  agentLaunchCallerNavigationId,
  callerRendersLaunchedChat,
  selectLaunchedTab
} from './agent-launch-caller-selection'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'
import {
  assertAgentLaunchTargetAuthorized,
  supportsAgentLaunch
} from './agent-launch-target-authorization'
import { admitLaunchListedEfforts } from './agent-launch-listed-efforts'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
import {
  publishEarlyTab,
  withPlacement,
  type AgentLaunchView
} from './agent-launch-tab-publication'
import { legacyAgentLaunchCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { activeAgentLaunchesFor } from './agent-launch-active'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { CUSTOM_CLI_AGENT_METHODS } from './custom-cli-agent-methods'
import { CUSTOM_ACP_AGENT_METHODS } from './custom-acp-agent-methods'

async function runAgentLaunch(
  { intent, decidedMode }: Awaited<ReturnType<typeof resolveUnlaunchedIntent>>,
  context: HostLaunchContext,
  view: AgentLaunchView,
  replaySafe?: ReplaySafeLaunch
): Promise<AgentLaunchResult> {
  const callerNavigationId = agentLaunchCallerNavigationId(context)
  const result = await executeAgentLaunch({
    runtime: context.runtime,
    intent,
    decidedMode,
    ...(context.agentLaunchPolicy?.signal && { signal: context.agentLaunchPolicy.signal }),
    surfaces: agentLaunchSurfaceFactory(
      context,
      replaySafe?.attachOperationId,
      replaySafe?.callerKey,
      // Workspace creation keeps host-wide chat activation, so the host's other clients open the new workspace on the chat.
      callerNavigationId !== null && intent.target.kind === 'existing',
      replaySafe?.terminalSpawn,
      view
    ),
    workspaces: agentLaunchWorkspaceFactory(context, intent.agent, replaySafe?.worktreeCreate),
    // The tab is shown as it is published, not after a prompt that can take a minute to land.
    onSurfacePublished: async (surface) => {
      try {
        context.agentLaunchPolicy?.onSurfacePublished?.(surface)
      } catch (error) {
        console.warn('[agent-launch] publication bookkeeping failed', error)
      }
      view.early?.surfacePublished(surface)
      replaySafe?.recordSurface(withPlacement(surface, view))
      await selectLaunchedTab(
        context,
        surface,
        view.presentation,
        callerNavigationId,
        intent.target.kind !== 'existing'
      )
    }
  })
  return withPlacement(result, view)
}

async function resolveCallerIntent(
  params: AgentLaunchParams,
  context: HostLaunchContext,
  early: AgentLaunchView['early']
): ReturnType<typeof resolveUnlaunchedIntent> {
  const resolved = await resolveUnlaunchedIntent(params, context.runtime, early, {
    callerRendersStructured: callerRendersLaunchedChat(context, params.agent)
  })
  const listedEfforts = await admitLaunchListedEfforts(params, context.runtime)
  return listedEfforts ? { ...resolved, intent: { ...resolved.intent, listedEfforts } } : resolved
}

async function refuseUnreachableFolder(
  params: AgentLaunchParams,
  context: HostLaunchContext
): Promise<void> {
  await refuseAgentLaunchInStoppedDistro(params, context, async () => {
    const { decidedMode } = await resolveCallerIntent(params, context, null)
    return decidedMode.mode === 'terminal'
  })
  await refuseCommandLaunchInMissingFolder(params, context)
}

/** Legacy unnamed launches retain the bounded create dedupe cache; named operations use durable admission. */
function runLegacyAgentLaunch(
  params: AgentLaunchParams,
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  // No early tab, as before: only a replay-safe launch shows its tab before its agent exists.
  const execute = async () => {
    await refuseUnreachableFolder(params, context)
    return runAgentLaunch(await resolveCallerIntent(params, context, null), context, {
      early: null,
      presentation: params.presentation
    })
  }
  if (params.target.kind === 'create-worktree' && params.target.create.clientMutationId) {
    const createTarget = params.target
    return context.runtime.parts.workspaceCreation.dedupeWorktreeCreate(
      legacyAgentLaunchCreateDedupeOptions(
        { ...params, target: createTarget },
        context.pairedDeviceId
      ),
      execute
    )
  }
  return execute()
}

async function executeReplaySafeAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext,
  fingerprint: string
): Promise<AgentLaunchResult> {
  // A retry still gets its recorded answer after the copy is turned off, even on a cold host.
  const copyId = agentCopyIdFromLaunchOptions(params.sessionOptions, params.chatOptions)
  const host = context.runtime.parts.host
  if (
    copyId &&
    !params.reuseTerminal &&
    findAgentCopy(host.requireStore().getSettings(), copyId)?.disabled
  ) {
    const store = await host.openAgentSessionRecordStore()
    if (!store.getOperationRow(agentLaunchOperationCallerKey(context), params.operationId)) {
      throw new OrchestrationError('agent_unconfigured', AGENT_COPY_DISABLED_MESSAGE)
    }
  }
  // Before the tab and the record, so the same operation can run once the folder is there.
  await refuseUnreachableFolder(params, context)
  // The tab is the host's first act: admission has a cold cost the user should not watch.
  const early = await publishEarlyTab(params, context)
  let admission: Awaited<ReturnType<typeof admitAgentLaunchOperation>>
  try {
    admission = await admitAgentLaunchOperation(context, params, fingerprint, Date.now())
  } catch (error) {
    early?.finish()
    throw error
  }
  if (admission.decision !== 'execute') {
    // No effect runs on refusal; remove only this request's empty tab, never a pane that survived for replay.
    early?.finish(
      admission.decision === 'refuse' &&
        admission.refusal.code !== 'agent_session_operation_unknown'
        ? admission.refusal.code
        : undefined
    )
    if (admission.decision === 'refuse') {
      throw agentLaunchRefusalError(admission.refusal)
    }
    return admission.result
  }
  early?.executing()
  return withEarlyTab(early, () =>
    executeAdmittedAgentLaunch(params, context, admission, {
      early,
      presentation: params.presentation
    })
  )
}

async function executeAdmittedAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext,
  admission: Extract<
    Awaited<ReturnType<typeof admitAgentLaunchOperation>>,
    { decision: 'execute' }
  >,
  view: AgentLaunchView
): Promise<AgentLaunchResult> {
  let resolved: Awaited<ReturnType<typeof resolveUnlaunchedIntent>>
  try {
    resolved = await resolveCallerIntent(params, context, view.early)
  } catch (error) {
    if (
      params.target.kind === 'existing' &&
      params.surface === 'chat' &&
      error instanceof WslBridgeOfflineError
    ) {
      const refusal = new AgentLaunchSurfaceUnavailableError(error.message)
      await settleQuietly(admission.fail(refusal.code, refusal))
      throw new AgentLaunchExecutionError(refusal, refusal.code)
    }
    await settleQuietly(admission.fail(agentLaunchFailureCode(error), error))
    throw error
  }
  const terminalSpawn = trackTerminalSpawnDispatch()
  const worktreeCreate = trackWorktreeCreateRefusal()
  const handedOff = prepareAgentHandoffCard(params, context)
  let result: AgentLaunchResult
  try {
    result = await runAgentLaunch(resolved, context, view, {
      attachOperationId: admission.attachOperationId,
      callerKey: admission.callerKey,
      terminalSpawn,
      worktreeCreate,
      recordSurface: (provisional) => void settleQuietly(admission.record(provisional))
    })
  } catch (error) {
    if (view.early?.closedByUser()) {
      await settleLaunchWhoseTabWasClosed(context, view.early, admission)
    }
    const failedWithoutEffects = launchFailureWithoutEffectsCode(
      error,
      resolved.intent.target.kind,
      terminalSpawn,
      worktreeCreate
    )
    if (failedWithoutEffects) {
      await settleQuietly(admission.fail(failedWithoutEffects, error))
    }
    throw new AgentLaunchExecutionError(error, failedWithoutEffects)
  }
  if (view.early?.closedByUser()) {
    // The user closed its tab after the spawn left: the agent stops, as any closed tab's does.
    await settleLaunchWhoseTabWasClosed(context, view.early, admission)
  }
  // Failed settlement leaves the provisional prompt unconfirmed (unknown for older callers), never not-delivered that invites duplication.
  await settleQuietly(admission.settle(result))
  return handedOff(result)
}

function runReplaySafeAgentLaunch(
  params: AgentLaunchParams & { operationId: string },
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  const callerKey = agentLaunchOperationCallerKey(context)
  const key = agentSessionOperationKey(callerKey, params.operationId)
  const fingerprint = computeAgentLaunchFingerprint(params)
  const activeAgentLaunches = activeAgentLaunchesFor(context.runtime)
  const active = activeAgentLaunches.get(key)
  if (active) {
    if (active.fingerprint !== fingerprint) {
      return Promise.reject(new Error('agent_session_operation_conflict'))
    }
    return active.promise
  }

  let promise: Promise<AgentLaunchResult>
  promise = executeReplaySafeAgentLaunch(params, context, fingerprint).finally(() => {
    if (activeAgentLaunches.get(key)?.promise === promise) {
      activeAgentLaunches.delete(key)
    }
  })
  activeAgentLaunches.set(key, { fingerprint, promise })
  return promise
}

export const AGENT_LAUNCH_METHODS = [
  defineLayoutWriteMethod({
    name: 'agent.launchReplay',
    requires: agentLaunchFeatureRequirement,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: AgentLaunchReplay,
    handler: async (params, context): Promise<AgentLaunchResult> => {
      if (!supportsAgentLaunch(context)) {
        throw new Error('agent_launch_replay_unsupported')
      }
      assertAgentLaunchTargetAuthorized(params.target, context)
      try {
        return await runReplaySafeAgentLaunch(params, context)
      } catch (error) {
        throw agentLaunchReplayAnswer(error, context)
      }
    }
  }),
  defineLayoutWriteMethod({
    name: 'agent.launch',
    requires: agentLaunchFeatureRequirement,
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: AgentLaunch,
    handler: (params, context): Promise<RpcResultByMethod['agent.launch']> =>
      launchAgentOnHost(params, context, pluginAgentLaunchPolicy(context))
  }),
  ...CUSTOM_CLI_AGENT_METHODS,
  ...CUSTOM_ACP_AGENT_METHODS
]

/** In-process schedules and RPC callers share admission, factories and prompt settlement. */
export async function launchAgentOnHost(
  { operationId, ...params }: AgentLaunchParams,
  context: RpcContext,
  policy?: HostLaunchContext['agentLaunchPolicy']
): Promise<AgentLaunchResult> {
  const host = { ...context, agentLaunchPolicy: policy }
  if (!supportsAgentLaunch(host)) {
    throw new Error('agent_launch_unsupported')
  }
  assertAgentLaunchTargetAuthorized(params.target, host)
  if (!operationId) {
    return runLegacyAgentLaunch(params, host)
  }
  return runReplaySafeAgentLaunch({ ...params, operationId }, host).catch((error: unknown) => {
    // Preserve the original error contract for callers of the optional-identity method.
    if (error instanceof AgentLaunchExecutionError) {
      throw error.cause instanceof AgentLaunchTabClosedError
        ? agentLaunchTabClosedAnswer(host)
        : error.cause
    }
    throw error
  })
}
