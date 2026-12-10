import {
  prepareFederationConfiguredWorkerStart,
  resolveWorkerConfiguredAgentParams
} from './worker-configured-agent-preflight'
import { resolveWorkerCustomAgent } from './worker-custom-agent-preflight'
import { formatDroppedRetryLaunchWarning } from './worker-launch-preferences'
import {
  prepareLocalWorkerStart,
  type prepareFederationAttachmentWorkerStart
} from './worker-start-validation'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from '../worker-start-selector-refusal'
import type { WorkerStartInput } from '../worker-start-input'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export async function probeWorkerOpenCodeModelLaunchSupport(
  runtime: OrcaRuntimeService,
  params: { agent?: string; model?: string; launchCommand?: string },
  target: { worktree?: string }
): Promise<boolean> {
  return Boolean(
    params.model &&
    params.agent &&
    runtime.resolveOrchestrationAgentLauncher(params.agent) === 'opencode' &&
    (await runtime.probeOrchestrationOpenCodeModelLaunchSupport({
      ...target,
      model: params.model,
      // A named custom agent's own command is the executable this start will run, so the probe
      // must resolve the model route for it rather than for the Settings command.
      ...(params.launchCommand ? { command: params.launchCommand } : {})
    }))
  )
}

export async function resolveLocalWorkerStartLaunch(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  existingWorktree: string
  targetLabel: WorkerStartSelectorLabel
  runtime: OrcaRuntimeService
  resolveTarget: () => Promise<{ repo?: string; worktree?: string }>
}) {
  const { createsWorktree, existingWorktree, targetLabel, runtime, resolveTarget } = args
  const launchParams = await refuseUnmatchedWorkerSelector(targetLabel, () =>
    resolveWorkerConfiguredAgentParams(runtime, args.params, resolveTarget)
  )
  // A named custom agent (Settings → Custom TUI agents) names the base agent and brings its own
  // command; the command is the saved one, never one the caller supplied. Only an `--agent` the
  // caller supplied itself may conflict with it: `launchParams.agent` is the alias-resolved agent,
  // and it is left out when the caller named none, because the retry defaults fill it from the
  // retried Dispatch and an inherited agent is not a conflict.
  const customAgent = resolveWorkerCustomAgent(runtime, {
    ...launchParams,
    agent: args.params.agent ? launchParams.agent : undefined
  })
  const selectedParams = customAgent
    ? { ...launchParams, agent: customAgent.agent, launchCommand: customAgent.command }
    : launchParams
  let openCodeModelLaunchSupported = false
  let probeDropWarning: string | undefined
  if (!createsWorktree && selectedParams.agent === 'opencode' && selectedParams.model) {
    try {
      openCodeModelLaunchSupported = await refuseUnmatchedWorkerSelector(targetLabel, () =>
        probeWorkerOpenCodeModelLaunchSupport(runtime, selectedParams, { worktree: existingWorktree })
      )
    } catch (error) {
      if (
        selectedParams.inheritedLaunchPreferences &&
        error instanceof OrchestrationError &&
        error.code === 'capability_unsupported'
      ) {
        probeDropWarning = formatDroppedRetryLaunchWarning(selectedParams, error.message)
      } else {
        throw error
      }
    }
  }
  const prepared = prepareLocalWorkerStart({
    params: probeDropWarning
      ? { ...selectedParams, model: undefined, effort: undefined, inheritedLaunchPreferences: false }
      : selectedParams,
    createsWorktree,
    runtime,
    openCodeModelLaunchSupported
  })
  const warning = probeDropWarning ?? prepared.launch.warning
  return {
    ...prepared,
    ...(warning ? { warning } : {}),
    ...(customAgent ? { customAgent } : {})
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
