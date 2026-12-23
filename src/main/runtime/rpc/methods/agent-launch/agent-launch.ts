/** Capability-gated surface routing; callers must inspect outcome.kind and receipt for fallback reasons.
 * Keep worktree.create's PTY/handle contract for older clients.
 * operationId adds durable at-most-once execution and recorded replay; unknown outcomes refuse, while stranded-surface recovery remains separate. */
import { agentLaunchFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { AgentLaunchTabClosedError } from '../../../../../shared/agent-launch/contracts/agent-launch-tab-closed'
import { computeAgentLaunchFingerprint } from '../../../../../shared/agent-launch/contracts/agent-launch-operation'
import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { agentSessionOperationKey } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { executeAgentLaunch } from '../../../../agent-launch/agent-launch-executor'
import { trackTerminalSpawnDispatch } from '../../../../agent-launch/agent-launch-not-started'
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
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
import {
  isRecordedOperation,
  publishEarlyTab,
  withPlacement,
  type AgentLaunchView
} from './agent-launch-tab-publication'
import { legacyAgentLaunchCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { activeAgentLaunchesFor } from './agent-launch-active'
import { requestedTabSplit } from '../../../session-tabs/layout/tab-split-open'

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
    workspaces: agentLaunchWorkspaceFactory(context, intent.agent),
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

/** Legacy unnamed launches retain the bounded create dedupe cache; named operations use durable admission. */
function runLegacyAgentLaunch(
  params: AgentLaunchParams,
  context: HostLaunchContext
): Promise<AgentLaunchResult> {
  // No early tab, as before: only a replay-safe launch shows its tab before its agent exists.
  const execute = async () => {
    // Checked here, so a retry that still finds its first result is not refused.
    const split = requestedTabSplit(context.runtime, params)
    return runAgentLaunch(
      await resolveUnlaunchedIntent(params, context.runtime, null, {
        callerRendersStructured: callerRendersLaunchedChat(context, params.agent)
      }),
      context,
      {
        early: null,
        presentation: params.presentation,
        split
      }
    )
  }
  if (params.target.kind === 'create-worktree' && params.target.create.clientMutationId) {
    const createTarget = params.target
    return context.runtime.dedupeWorktreeCreate(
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
  if (params.split) {
    // Only the opened store tells a replay from a new launch.
    await context.runtime.openAgentSessionRecordStore()
  }
  // A launch that already ran answers for itself, whatever draws tabs now.
  const split = isRecordedOperation(params, context)
    ? undefined
    : requestedTabSplit(context.runtime, params)
  // The tab is the host's first act: admission has a cold cost the user should not watch.
  const early = await publishEarlyTab(params, context, split)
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
      presentation: params.presentation,
      split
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
    resolved = await resolveUnlaunchedIntent(params, context.runtime, view.early, {
      callerRendersStructured: callerRendersLaunchedChat(context, params.agent)
    })
  } catch (error) {
    await settleQuietly(admission.fail(agentLaunchFailureCode(error), error))
    throw error
  }
  const terminalSpawn = trackTerminalSpawnDispatch()
  const handedOff = prepareAgentHandoffCard(params, context)
  let result: AgentLaunchResult
  try {
    result = await runAgentLaunch(resolved, context, view, {
      attachOperationId: admission.attachOperationId,
      callerKey: admission.callerKey,
      terminalSpawn,
      recordSurface: (provisional) => void settleQuietly(admission.record(provisional))
    })
  } catch (error) {
    if (view.early?.closedByUser()) {
      await settleLaunchWhoseTabWasClosed(context, view.early, admission)
    }
    const failedWithoutEffects = launchFailureWithoutEffectsCode(
      error,
      resolved.intent.target.kind,
      terminalSpawn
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
    params: AgentLaunch,
    handler: (params, context) =>
      launchAgentOnHost(params, context, pluginAgentLaunchPolicy(context))
  })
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
