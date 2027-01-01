/** Use the launch catalog for every caller's model/effort validation so CLI and orchestration refusals agree. */

import type { AgentLaunchPreferences } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { piModelOptionIdRefusal } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { requiresLiveEffortOption } from '../../agent-session/options/model-catalog/agent-model-catalog-ownership'
import { launchAcceptsChoice } from '../../agent-session/options/launch/agent-session-option-launch-values'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
import type { AgentLaunchSurface } from '../contracts/agent-launch-surface'
import type { TuiAgent } from '../catalog/tui-agent'

export {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from './opencode-model-refusals'

type AgentLaunchModelPreferenceRefusal = {
  code: 'invalid_argument' | 'capability_unsupported'
  message: string
}

type AgentLaunchModelPreferenceCheck =
  | { preferences: Omit<AgentLaunchPreferences, 'listedEfforts'> | undefined }
  | { refusal: AgentLaunchModelPreferenceRefusal }

export function isStructuredOnlyWorkerLaunchPreferences(agent: TuiAgent): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  return Boolean(catalog?.supportsWorkerLaunchPreferences && !catalog.modelApply.launchArgs)
}

export function structuredOnlyModelLaunchRefusal(agent: TuiAgent): string {
  return `Agent ${agent} only supports --model and --effort in Chat mode. Switch ${agent} to Chat mode (or pass --surface chat), or omit --model.`
}

export function checkAgentLaunchModelPreferences(args: {
  agent: TuiAgent
  /** OpenCode model choices need a fresh terminal on a supported execution host. */
  openCodeModelLaunchSupported?: boolean
  createsWorktree?: boolean
  surface?: AgentLaunchSurface
  model?: string
  effort?: string
  /** Efforts the launching host lists for this model. Null means the listing timed out. */
  listedEfforts?: readonly string[] | null
  serviceTier?: string
}): AgentLaunchModelPreferenceCheck {
  if (args.serviceTier !== undefined) {
    if (args.agent !== 'codex') {
      return refuse('invalid_argument', 'Only Codex supports --service-tier.')
    }
    if (!args.model) {
      return refuse('invalid_argument', '--service-tier requires --model.')
    }
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(args.serviceTier)) {
      return refuse('invalid_argument', 'Invalid --service-tier id.')
    }
  }
  if (args.effort && !args.model) {
    return refuse('invalid_argument', '--effort requires --model.')
  }
  if (!args.model) {
    return { preferences: undefined }
  }
  if (args.agent === 'opencode' && args.createsWorktree) {
    return refuse(
      'capability_unsupported',
      'OpenCode model selection requires an existing worktree. Use --worktree current or an existing worktree selector, or omit --model.'
    )
  }
  if (args.agent === 'opencode' && args.openCodeModelLaunchSupported !== true) {
    return refuse(
      'capability_unsupported',
      'OpenCode cannot apply a model choice on this execution host. Use a fresh local terminal in an existing workspace, or omit --model.'
    )
  }

  const catalog = getAgentSessionOptionLaunchCatalog(args.agent)
  if (!catalog?.supportsWorkerLaunchPreferences) {
    return refuse(
      'invalid_argument',
      `Agent ${args.agent} does not support launch-time model selection. Omit --model to run the model from its own config.`
    )
  }
  const structuredOnly = !catalog.modelApply.launchArgs
  if (structuredOnly && args.surface === 'terminal') {
    return refuse('invalid_argument', structuredOnlyModelLaunchRefusal(args.agent))
  }

  const piRefusal = args.agent === 'pi' ? piModelOptionIdRefusal(args.model) : undefined
  if (piRefusal) {
    return refuse('invalid_argument', piRefusal)
  }

  const listedEfforts = args.listedEfforts ?? undefined
  if (args.effort && !requiresLiveEffortOption(args.agent)) {
    const supported = listedEfforts ? ` Supported efforts: ${listedEfforts.join(', ')}.` : ''
    if ((args.agent === 'opencode' || args.agent === 'opencode2') && args.model.includes('#')) {
      return refuse(
        'invalid_argument',
        'Cannot combine --effort with an OpenCode model that already includes a #variant.'
      )
    }
    const model = findCatalogModel(catalog, args.model)
    const option =
      findCatalogOption(model, 'effort') ??
      (!model
        ? catalog.unknownModelOptions?.find((candidate) => candidate.id === 'effort')
        : undefined)
    const accepted = option
      ? launchAcceptsChoice(catalog, model, option, args.effort, listedEfforts)
      : !model && catalog.unknownModelLaunchOnlyEfforts?.includes(args.effort) === true
    if (!accepted) {
      return refuse(
        'invalid_argument',
        // Older remote retries recognize “requested launch preferences” as a pre-launch refusal.
        args.listedEfforts === null
          ? `Timed out checking the requested launch preferences for ${args.agent} model ${args.model} (effort ${args.effort}). The model list did not finish loading.`
          : `Agent ${args.agent} model ${args.model} does not support effort ${args.effort}.${supported}`
      )
    }
  }

  const requested: { model: string; effort?: string } = {
    model: args.model,
    ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
    ...(args.effort ? { effort: args.effort } : {})
  }
  if (structuredOnly) {
    return { preferences: requested }
  }
  const resolved = resolveAgentSessionOptionLaunch(
    args.agent,
    requested,
    [],
    false,
    [],
    undefined,
    undefined,
    listedEfforts
  )
  // OpenCode applies effort in the execution-host config overlay (2.x terminal) or ACP (chat), not CLI argv.
  if (
    resolved.appliedValues.model !== args.model ||
    (args.agent !== 'opencode' && resolved.appliedValues.effort !== args.effort) ||
    resolved.appliedValues.serviceTier !== args.serviceTier
  ) {
    return refuse(
      'invalid_argument',
      `Agent ${args.agent} cannot apply the requested launch preferences.`
    )
  }
  return { preferences: requested }
}

function refuse(
  code: AgentLaunchModelPreferenceRefusal['code'],
  message: string
): AgentLaunchModelPreferenceCheck {
  return { refusal: { code, message } }
}
