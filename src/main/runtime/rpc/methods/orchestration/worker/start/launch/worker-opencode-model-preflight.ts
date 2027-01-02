import {
  prepareFederationConfiguredWorkerStart,
  resolveWorkerConfiguredAgentParams
} from './worker-configured-agent-preflight'
import {
  agentCommandOverrideRefusal,
  formatDroppedInheritedLaunchWarning
} from './worker-launch-preferences'
import {
  prepareLocalWorkerStart,
  type prepareFederationAttachmentWorkerStart
} from './worker-start-validation'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from '../worker-start-selector-refusal'
import type { WorkerStartInput } from '../worker-start-input'
import { assertHostAccountPinUpdates } from '../../../../../../../providers/accounts/workspace-account-pin'
import { assertWorkerAccountPinForAgent } from '../placement/worker-workspace-account-pin'
import { readAntigravityListedEfforts } from '../../../../../../agent-session/model-catalog/antigravity-listed-efforts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { AgentWorkersPart } from '../../../../../../orchestration/workers/agent-workers-part'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { OPENCODE_RESUME_PREFERENCES_REFUSAL } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'

export async function probeWorkerOpenCodeModelLaunchSupport(
  workers: Pick<
    AgentWorkersPart,
    'probeOrchestrationOpenCodeModelLaunchSupport' | 'resolveOrchestrationAgentLauncher'
  >,
  params: { agent?: string; model?: string },
  target: { worktree?: string }
): Promise<boolean> {
  return Boolean(
    params.model &&
    params.agent &&
    workers.resolveOrchestrationAgentLauncher(params.agent) === 'opencode' &&
    (await workers.probeOrchestrationOpenCodeModelLaunchSupport({ ...target, model: params.model }))
  )
}

export async function resolveLocalWorkerStartLaunch(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  existingWorktree: string
  reopensTerminal?: true
  reopensChat: boolean
  targetLabel: WorkerStartSelectorLabel
  runtime: OrcaRuntimeService
  resolveTarget: () => Promise<{ repo?: string; worktree?: string }>
}) {
  const { createsWorktree, existingWorktree, targetLabel, runtime, resolveTarget } = args
  const launchParams = await refuseUnmatchedWorkerSelector(targetLabel, () =>
    resolveWorkerConfiguredAgentParams(runtime.parts.workers, args.params, resolveTarget, {
      customAcp: args.reopensChat || args.params.inheritedCustomAcpAgent ? 'recorded' : 'start'
    })
  )
  let openCodeModelLaunchSupported = false
  let resumeDropWarning: string | undefined
  let terminalRefusal: string | undefined
  if (
    args.reopensTerminal &&
    launchParams.agent === 'opencode' &&
    (launchParams.model || launchParams.effort)
  ) {
    // A follow-up's model and effort are always inherited, so they drop rather than refuse.
    resumeDropWarning = formatDroppedInheritedLaunchWarning(
      launchParams,
      OPENCODE_RESUME_PREFERENCES_REFUSAL
    )
  } else if (!createsWorktree && launchParams.agent === 'opencode' && launchParams.model) {
    try {
      openCodeModelLaunchSupported = await refuseUnmatchedWorkerSelector(targetLabel, () =>
        probeWorkerOpenCodeModelLaunchSupport(runtime.parts.workers, launchParams, {
          worktree: existingWorktree
        })
      )
    } catch (error) {
      if (
        launchParams.inheritedLaunchPreferences &&
        error instanceof OrchestrationError &&
        error.code === 'capability_unsupported'
      ) {
        terminalRefusal = error.message
      } else {
        throw error
      }
    }
  }
  const prepared = await prepareLocalWorkerStart({
    params: resumeDropWarning
      ? { ...launchParams, model: undefined, effort: undefined, inheritedLaunchPreferences: false }
      : launchParams,
    createsWorktree,
    runtime,
    openCodeModelLaunchSupported,
    listedEfforts: await readAntigravityListedEfforts(runtime, launchParams, resolveTarget)
  })
  assertWorkerAccountPinForAgent(args.params, prepared.agent)
  // A new worktree holds no pin yet, so it is judged as worktree creation is, before anything exists.
  if (createsWorktree) {
    assertHostAccountPinUpdates(args.params, {})
  }
  // A resume runs the worker's recorded command, not the one in Settings.
  if (launchParams.inheritedLaunchPreferences && !args.reopensTerminal && prepared.agent) {
    terminalRefusal ??= agentCommandOverrideRefusal(
      runtime.parts.host,
      prepared.agent,
      prepared.launch.preferences ?? {}
    )
  }
  return {
    ...prepared,
    ...(terminalRefusal ? { launch: { ...prepared.launch, terminalRefusal } } : {}),
    ...(resumeDropWarning ? { warning: resumeDropWarning } : {})
  }
}

export async function prepareFederationWorkerLaunchOnHost(
  args: Omit<
    Parameters<typeof prepareFederationAttachmentWorkerStart>[0],
    'openCodeModelLaunchSupported'
  >
) {
  const params = await resolveWorkerConfiguredAgentParams(
    args.runtime.parts.workers,
    args.params,
    async () =>
      args.createsWorktree ? { repo: args.params.repo } : { worktree: args.params.worktree }
  )
  const openCodeModelLaunchSupported =
    !args.createsWorktree &&
    (await probeWorkerOpenCodeModelLaunchSupport(args.runtime.parts.workers, params, {
      worktree: params.worktree
    }))
  return prepareFederationConfiguredWorkerStart({ ...args, params, openCodeModelLaunchSupported })
}
