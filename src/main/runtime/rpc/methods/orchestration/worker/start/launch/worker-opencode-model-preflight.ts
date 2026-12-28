import {
  prepareFederationConfiguredWorkerStart,
  resolveWorkerConfiguredAgentParams
} from './worker-configured-agent-preflight'
import { formatDroppedInheritedLaunchWarning } from './worker-launch-preferences'
import {
  prepareLocalWorkerStart,
  type prepareFederationAttachmentWorkerStart
} from './worker-start-validation'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from '../worker-start-selector-refusal'
import type { WorkerStartInput } from '../worker-start-input'
import {
  agentCopyBase,
  selectsAgent
} from '../../../../../../../../shared/agent-launch/catalog/agent-copies'
import { readAntigravityListedEfforts } from '../../../../../../agent-session/model-catalog/antigravity-listed-efforts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { AgentWorkersPart } from '../../../../../../orchestration/workers/agent-workers-part'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { OPENCODE_RESUME_PREFERENCES_REFUSAL } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

export async function probeWorkerOpenCodeModelLaunchSupport(
  workers: Pick<
    AgentWorkersPart,
    'probeOrchestrationOpenCodeModelLaunchSupport' | 'resolveOrchestrationAgentLauncher'
  >,
  params: { agent?: string; model?: string },
  target: { worktree?: string }
): Promise<boolean> {
  // An OpenCode copy is probed on the route it launches with: its own command and env.
  const copyBase = params.agent ? agentCopyBase(params.agent) : null
  const agent = copyBase ?? params.agent
  return Boolean(
    params.model &&
    agent &&
    workers.resolveOrchestrationAgentLauncher(agent) === 'opencode' &&
    (await workers.probeOrchestrationOpenCodeModelLaunchSupport({
      ...target,
      model: params.model,
      ...(copyBase ? { agentCopy: params.agent } : {})
    }))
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
  const launchParams = await refuseUnmatchedWorkerSelector(targetLabel, () =>
    resolveWorkerConfiguredAgentParams(runtime.parts.workers, args.params, resolveTarget)
  )
  let openCodeModelLaunchSupported = false
  let probeDropWarning: string | undefined
  if (
    args.reopensTerminal &&
    selectsAgent(launchParams.agent, 'opencode') &&
    (launchParams.model || launchParams.effort)
  ) {
    // A follow-up's model and effort are always inherited, so they drop rather than refuse.
    probeDropWarning = formatDroppedInheritedLaunchWarning(
      launchParams,
      OPENCODE_RESUME_PREFERENCES_REFUSAL
    )
  } else if (
    !createsWorktree &&
    selectsAgent(launchParams.agent, 'opencode') &&
    launchParams.model
  ) {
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
        probeDropWarning = formatDroppedInheritedLaunchWarning(launchParams, error.message)
      } else {
        throw error
      }
    }
  }
  const prepared = await prepareLocalWorkerStart({
    params: probeDropWarning
      ? { ...launchParams, model: undefined, effort: undefined, inheritedLaunchPreferences: false }
      : launchParams,
    createsWorktree,
    runtime,
    openCodeModelLaunchSupported,
    listedEfforts: await readAntigravityListedEfforts(runtime, launchParams, resolveTarget)
  })
  const warning = probeDropWarning ?? prepared.launch.warning
  return { ...prepared, ...(warning ? { warning } : {}) }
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
