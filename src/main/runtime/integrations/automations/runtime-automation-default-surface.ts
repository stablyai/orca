import {
  hostQualifiedRepoSelector,
  runtimeRepoSelectorText
} from '../../workspaces/catalog/runtime-repo-selector'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hasExtraAgentArgs } from '../../../../shared/agent-launch/startup/automation-extra-agent-args'
import type {
  AgentLaunchSupportPlace,
  CreateSupportRuntime
} from '../../../agent-launch/agent-launch-support-place'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationTargetResolvers
} from './runtime-automation-run-context'
import { resolveRuntimeAutomationTarget } from './runtime-automation-target'

type DefaultSurfaceResolvers = RuntimeAutomationTargetResolvers & {
  getStructuredAgentSessionCreateSupport: CreateSupportRuntime['getStructuredAgentSessionCreateSupport']
}

function hasTerminalAutomationArguments(
  input: Pick<RuntimeAutomationCreateInput, 'extraAgentArgs' | 'launchSetupPatch'>
): boolean {
  if (hasExtraAgentArgs(input.extraAgentArgs)) {
    return true
  }
  const patch = input.launchSetupPatch
  if (!patch) {
    return false
  }
  return (
    hasExtraAgentArgs(patch.copy?.extraAgentArgs) ||
    hasExtraAgentArgs(patch.copy?.agentArgs) ||
    ((patch.arguments?.kind === 'legacy-extras' || patch.arguments?.kind === 'value') &&
      hasExtraAgentArgs(patch.arguments.value)) ||
    hasExtraAgentArgs(patch.sources?.extraAgentArgs) ||
    hasExtraAgentArgs(patch.sources?.legacyArguments) ||
    (patch.sources?.arguments?.kind === 'value' && hasExtraAgentArgs(patch.sources.arguments.value))
  )
}

export async function withDefaultAutomationLaunchSetup(
  store: RuntimeStore,
  resolvers: DefaultSurfaceResolvers,
  input: RuntimeAutomationCreateInput
): Promise<RuntimeAutomationCreateInput> {
  if (
    input.bot ||
    input.launchSetupPatch?.surface !== undefined ||
    input.launchSetupPatch?.copy?.surface !== undefined ||
    (input.extraAgentArgs !== undefined && typeof input.extraAgentArgs !== 'string') ||
    (input.launchSetupPatch !== undefined && input.extraAgentArgs !== undefined) ||
    hasTerminalAutomationArguments(input)
  ) {
    return input
  }
  const { decideAgentLaunchMode, resolveAgentLaunchModeOnHost } =
    await import('../../../agent-launch/agent-launch-mode')
  const initial = decideAgentLaunchMode({
    placement: { agent: input.agentId },
    settings: store.getSettings()
  })
  let surface: 'chat' | 'terminal' = 'terminal'
  if (initial.mode === 'structured') {
    const target = await resolveRuntimeAutomationTarget(resolvers, input)
    if (input.reuseSession && target.workspaceMode !== 'existing') {
      return input
    }
    const place: AgentLaunchSupportPlace =
      target.workspaceMode === 'existing' && target.workspaceId
        ? { worktreeId: target.workspaceId }
        : { repoSelector: `id:${target.projectId}` }
    const hostId = target.repo ? getRepoExecutionHostId(target.repo) : undefined
    const supportRuntime: CreateSupportRuntime & { requireStore: () => RuntimeStore } = {
      requireStore: () => store,
      getStructuredAgentSessionCreateSupport: (targetPlace, agent, options) =>
        resolvers.getStructuredAgentSessionCreateSupport(
          typeof targetPlace === 'string'
            ? targetPlace
            : {
                repo: hostQualifiedRepoSelector(runtimeRepoSelectorText(targetPlace.repo), hostId)
              },
          agent,
          options
        )
    }
    const receipt = await resolveAgentLaunchModeOnHost(
      supportRuntime,
      initial,
      place,
      input.agentId
    )
    surface = receipt.mode === 'structured' ? 'chat' : 'terminal'
  }
  return {
    ...input,
    extraAgentArgs: undefined,
    launchSetupPatch: { ...input.launchSetupPatch, surface }
  }
}
