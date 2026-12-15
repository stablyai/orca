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

export const OPENCODE_MODEL_VERSION_REFUSAL =
  'OpenCode cannot safely start with a chosen model on this version. Update OpenCode to a supported release, or omit the model choice.'
export const OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL =
  'Orca could not read the OpenCode version. Run the configured OpenCode command with --version to check its output, or omit the model choice.'
export const OPENCODE_MODEL_NOT_FOUND_REFUSAL =
  'OpenCode could not be found. Install OpenCode or set the OpenCode command in Settings to its full path, or omit the model choice.'
export const OPENCODE_MODEL_TRANSPORT_REFUSAL =
  'OpenCode cannot apply this model choice to this launch. Start a fresh local terminal with supported launch arguments, or omit the model choice.'
export const OPENCODE_MODEL_CONFIG_REFUSAL =
  'OpenCode could not apply this model choice to the launch configuration. Check the OpenCode launch configuration and try again, or omit the model choice.'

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
  fastMode?: boolean
}): AgentLaunchModelPreferenceCheck {
  if (args.effort && !args.model) {
    return refuse('invalid_argument', '--effort requires --model.')
  }
  if (args.fastMode !== undefined && !args.model) {
    return refuse('invalid_argument', '--fast requires --model.')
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

  if (args.effort) {
    const model = findCatalogModel(catalog, args.model)
    const option =
      findCatalogOption(model, 'effort') ??
      (!model
        ? catalog.unknownModelOptions?.find((candidate) => candidate.id === 'effort')
        : undefined)
    if (!option || !launchAcceptsChoice(catalog, model, option, args.effort)) {
      return refuse(
        'invalid_argument',
        `Agent ${args.agent} model ${args.model} does not support effort ${args.effort}.`
      )
    }
  }

  if (args.fastMode !== undefined) {
    const option = findCatalogOption(findCatalogModel(catalog, args.model), 'fastMode')
    if (
      option?.kind.type !== 'boolean' ||
      (!option.apply.launchArgs && !option.apply.composedIntoModel)
    ) {
      return refuse(
        'capability_unsupported',
        `Agent ${args.agent} model ${args.model} does not support Fast at launch.`
      )
    }
  }

  const requested: AgentLaunchPreferences = {
    model: args.model,
    ...(args.effort ? { effort: args.effort } : {}),
    ...(args.fastMode !== undefined ? { fastMode: args.fastMode } : {})
  }
  if (structuredOnly) {
    return { preferences: requested }
  }
  const resolved = resolveAgentSessionOptionLaunch(args.agent, requested, [], false)
  if (
    resolved.appliedValues.model !== args.model ||
    resolved.appliedValues.effort !== args.effort ||
    resolved.appliedValues.fastMode !== args.fastMode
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
