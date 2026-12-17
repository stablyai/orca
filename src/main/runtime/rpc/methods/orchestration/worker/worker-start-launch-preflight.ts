import { resolveWorkerRoleParams } from '../../../../../../shared/orchestration-worker-roles'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { lineageModeForResolvedAgent } from './start/worker-chat-lineage'
import { resolveLocalWorkerStartPreferences } from './start/launch/worker-opencode-model-preflight'
import type { WorkerWorktreeCreationTarget } from './start/placement/worker-worktree-creation'
import type { WorkerStartInput } from './start/worker-start-input'
import { preflightStructuredWorkerFast } from './worker-structured-fast-preflight'
import { prepareLocalWorkerStart } from './start/launch/worker-start-validation'
import {
  preflightWorkerAgentOnHost,
  preflightWorkerLaunchMode
} from './start/launch/worker-agent-host-preflight'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from './start/worker-start-selector-refusal'

export async function preflightLocalWorkerStartLaunch(args: {
  params: WorkerStartInput
  runtime: OrcaRuntimeService
  existingWorktree: string
  targetLabel: WorkerStartSelectorLabel
  createsWorktree: boolean
  creationTargetFor: () => Promise<WorkerWorktreeCreationTarget>
  reopensTerminal?: true
  mode: WorkerStartModeReceipt
  chatLineage?: boolean
}) {
  const { params, runtime, existingWorktree, createsWorktree, targetLabel } = args
  const { launchParams, openCodeModelLaunchSupported, probeDropWarning } =
    await resolveLocalWorkerStartPreferences({
      params,
      createsWorktree,
      existingWorktree,
      targetLabel,
      runtime,
      resolveTarget: async () =>
        createsWorktree
          ? { repo: (await args.creationTargetFor()).repoSelector }
          : { worktree: existingWorktree }
    })
  const mode = lineageModeForResolvedAgent(runtime, args.mode, {
    chatLineage: args.chatLineage,
    params,
    agent: launchParams.agent
  })

  let fastWorkspace: Awaited<ReturnType<typeof runtime.showManagedTerminalWorkspace>> | undefined
  let fastWorkerMode: WorkerStartModeReceipt | undefined
  let structuredFastModeSupported = false
  let structuredFastServiceTier: string | undefined
  if (
    launchParams.fastMode !== undefined &&
    (launchParams.agent === 'claude' || launchParams.agent === 'codex') &&
    mode.mode === 'structured'
  ) {
    if (createsWorktree) {
      throw new OrchestrationError(
        'capability_unsupported',
        'Claude and Codex Fast need an existing workspace with a verified model catalog. No effects were applied.',
        { effectsApplied: false }
      )
    }
    fastWorkspace = await refuseUnmatchedWorkerSelector(args.targetLabel, () =>
      runtime.showManagedTerminalWorkspace(existingWorktree)
    )
    fastWorkerMode = await preflightWorkerAgentOnHost({
      runtime,
      mode,
      agent: launchParams.agent,
      resolvedWorktree: fastWorkspace
    })
    if (fastWorkerMode.mode === 'structured') {
      structuredFastServiceTier = await preflightStructuredWorkerFast({
        runtime,
        agent: launchParams.agent,
        model: launchParams.model,
        fastMode: launchParams.fastMode,
        worktree: `id:${fastWorkspace.id}`
      })
      structuredFastModeSupported = true
    }
  }

  const prepared = await prepareLocalWorkerStart({
    params: launchParams,
    createsWorktree,
    runtime,
    openCodeModelLaunchSupported,
    structuredFastModeSupported,
    structuredFastServiceTier
  })
  const warning = probeDropWarning ?? prepared.launch.warning
  return { ...prepared, launchParams, fastWorkspace, fastWorkerMode, warning }
}

export async function preflightPreparedWorkerStart(
  args: Omit<Parameters<typeof preflightWorkerLaunchMode>[0], 'resolvedLaunch'> & {
    createsWorktree: boolean
  },
  prepared: Awaited<ReturnType<typeof preflightLocalWorkerStartLaunch>>
) {
  const preflight = await preflightWorkerLaunchMode({
    ...args,
    mode: prepared.fastWorkerMode ?? args.mode,
    resolvedLaunch: prepared
  })
  const { runtime, agent, createsWorktree, creationTarget, resolvedWorktree } = args
  const { launch, mode } = preflight
  const params = prepared.launchParams
  if (
    agent &&
    (mode.mode === 'terminal' || createsWorktree) &&
    (params.role || params.fastMode !== undefined)
  ) {
    await runtime.preflightOrchestrationWorkerLaunch(
      agent,
      launch.preferences,
      createsWorktree
        ? { repo: creationTarget?.repoSelector ?? params.repo }
        : resolvedWorktree
          ? { worktree: `id:${resolvedWorktree.id}` }
          : {}
    )
  }
  return preflight
}

export function applyWorkerStartRole(runtime: OrcaRuntimeService, params: WorkerStartInput) {
  if (!params.role) {
    return params
  }
  try {
    return resolveWorkerRoleParams(
      params,
      runtime.requireStore().getSettings().orchestrationWorkerRoles
    )
  } catch (error) {
    throw new OrchestrationError(
      'invalid_argument',
      error instanceof Error ? error.message : 'Invalid worker role profile.',
      { effectsApplied: false }
    )
  }
}
