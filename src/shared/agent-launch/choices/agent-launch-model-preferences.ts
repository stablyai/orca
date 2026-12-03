/** Use the launch catalog for every caller's model/effort validation so CLI and orchestration refusals agree. */

import type { AgentLaunchPreferences } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { piModelOptionIdRefusal } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import {
  launchAcceptsChoice,
  resolveAgentSessionOptionLaunch
} from '../../agent-session/options/launch/agent-session-option-launch'
import type { AgentLaunchSurface } from '../contracts/agent-launch-surface'
import type { TuiAgent } from '../catalog/tui-agent'

export {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from './opencode-model-refusals'

export type AgentLaunchModelPreferenceRefusal = {
  code: 'invalid_argument' | 'capability_unsupported'
  message: string
}

export type AgentLaunchModelPreferenceCheck =
  | { preferences: AgentLaunchPreferences | undefined }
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
  fast?: boolean
  serviceTier?: string
}): AgentLaunchModelPreferenceCheck {
  if (args.effort && !args.model) {
    return refuse('invalid_argument', '--effort requires --model.')
  }
  if (
    args.fast &&
    args.serviceTier &&
    args.serviceTier !== 'priority' &&
    args.serviceTier !== 'fast'
  ) {
    return refuse('invalid_argument', '--fast and --service-tier cannot disagree.')
  }
  if (!args.model && !args.fast && !args.serviceTier) {
    return { preferences: undefined }
  }
  if (args.model && args.agent === 'opencode' && args.createsWorktree) {
    return refuse(
      'capability_unsupported',
      'OpenCode model selection requires an existing worktree. Use --worktree current or an existing worktree selector, or omit --model.'
    )
  }
  if (args.model && args.agent === 'opencode' && args.openCodeModelLaunchSupported !== true) {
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

  if (args.model) {
    const piRefusal = args.agent === 'pi' ? piModelOptionIdRefusal(args.model) : undefined
    if (piRefusal) {
      return refuse('invalid_argument', piRefusal)
    }
  }

  const model = args.model ? findCatalogModel(catalog, args.model) : undefined
  const findOption = (id: 'effort' | 'fastMode' | 'serviceTier') =>
    findCatalogOption(model, id) ??
    (!model ? catalog.unknownModelOptions?.find((candidate) => candidate.id === id) : undefined)

  if (args.effort) {
    const option = findOption('effort')
    if (!option || !launchAcceptsChoice(catalog, model, option, args.effort)) {
      return refuse(
        'invalid_argument',
        `Agent ${args.agent} model ${args.model} does not support effort ${args.effort}.`
      )
    }
  }

  let fastMode: string | undefined
  let serviceTier = args.serviceTier
  if (args.fast) {
    if (findOption('fastMode')) {
      fastMode = 'true'
    } else if (findOption('serviceTier')) {
      serviceTier = args.serviceTier ?? 'priority'
    } else {
      return refuse('invalid_argument', `Agent ${args.agent} does not support --fast.`)
    }
  }
  if (args.serviceTier && !findOption('serviceTier')) {
    return refuse('invalid_argument', `Agent ${args.agent} does not support --service-tier.`)
  }

  const requested: AgentLaunchPreferences = {
    ...(args.model ? { model: args.model } : {}),
    ...(args.effort ? { effort: args.effort } : {}),
    ...(fastMode ? { fastMode } : {}),
    ...(serviceTier ? { serviceTier } : {})
  }
  if (structuredOnly) {
    return { preferences: requested }
  }
  const resolved = resolveAgentSessionOptionLaunch(args.agent, requested, [], false)
  if (
    resolved.appliedValues.model !== args.model ||
    resolved.appliedValues.effort !== args.effort ||
    (fastMode ? resolved.appliedValues.fastMode !== true : false) ||
    (serviceTier ? resolved.appliedValues.serviceTier !== serviceTier : false)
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
