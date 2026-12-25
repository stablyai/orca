import {
  prepareFederationConfiguredWorkerStart,
  resolveWorkerConfiguredAgentParams
} from './worker-configured-agent-preflight'
import {
  agentCommandOverrideRefusal,
  formatDroppedInheritedLaunchWarning
} from './worker-launch-preferences'
import { readWorkerListedEfforts } from './worker-listed-efforts'
import {
  prepareLocalWorkerStart,
  type prepareFederationAttachmentWorkerStart
} from './worker-start-validation'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from '../worker-start-selector-refusal'
import { withoutBotModelUnlistedOffHost } from '../worker-bot-launch-defaults'
import type { WorkerStartInput } from '../worker-start-input'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { OPENCODE_RESUME_PREFERENCES_REFUSAL } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

export async function probeWorkerOpenCodeModelLaunchSupport(
  runtime: OrcaRuntimeService,
  params: { agent?: string; model?: string },
  target: { worktree?: string }
): Promise<boolean> {
  return Boolean(
    params.model &&
    params.agent &&
    runtime.resolveOrchestrationAgentLauncher(params.agent) === 'opencode' &&
    (await runtime.probeOrchestrationOpenCodeModelLaunchSupport({ ...target, model: params.model }))
  )
}

export async function resolveLocalWorkerStartLaunch(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  existingWorktree: string
  reopensTerminal?: true
  targetLabel: WorkerStartSelectorLabel
  runtime: OrcaRuntimeService
  resolveTarget: () => Promise<{ repo?: string; worktree?: string }>
}) {
  const { createsWorktree, existingWorktree, targetLabel, runtime, resolveTarget } = args
  const launchParams = await refuseUnmatchedWorkerSelector(targetLabel, async () =>
    withoutBotModelUnlistedOffHost(
      runtime,
      await resolveWorkerConfiguredAgentParams(runtime, args.params, resolveTarget),
      resolveTarget
    )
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
        probeWorkerOpenCodeModelLaunchSupport(runtime, launchParams, { worktree: existingWorktree })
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
    listedEfforts: await readWorkerListedEfforts(runtime, launchParams, resolveTarget)
  })
  // A resume runs the worker's recorded command, not the one in Settings.
  if (launchParams.inheritedLaunchPreferences && !args.reopensTerminal && prepared.agent) {
    terminalRefusal ??= agentCommandOverrideRefusal(
      runtime,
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
  const params = await resolveWorkerConfiguredAgentParams(args.runtime, args.params, async () =>
    args.createsWorktree ? { repo: args.params.repo } : { worktree: args.params.worktree }
  )
  const openCodeModelLaunchSupported =
    !args.createsWorktree &&
    (await probeWorkerOpenCodeModelLaunchSupport(args.runtime, params, {
      worktree: params.worktree
    }))
  return prepareFederationConfiguredWorkerStart({ ...args, params, openCodeModelLaunchSupported })
}
