/** Use the launch catalog for every caller's model/effort validation so CLI and orchestration refusals agree. */

import type { AgentLaunchPreferences } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { CLAUDE_MODELS_WITHOUT_ULTRACODE } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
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
  ultracode?: boolean
}): AgentLaunchModelPreferenceCheck {
  if (args.effort && !args.model) {
    return refuse('invalid_argument', '--effort requires --model.')
  }
  if (args.ultracode) {
    const offered = getAgentSessionOptionLaunchCatalog(args.agent)?.launchOnlyOptions?.some(
      (option) => option.id === 'ultracode'
    )
    if (!offered || (args.model && CLAUDE_MODELS_WITHOUT_ULTRACODE.test(args.model))) {
      return refuse(
        'invalid_argument',
        `${offered ? `Model ${args.model}` : `Agent ${args.agent}`} does not support Ultracode. Omit --ultracode.`
      )
    }
  }
  if (!args.model) {
    return { preferences: args.ultracode ? { ultracode: 'true' } : undefined }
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
    if (args.agent === 'opencode' && args.model.includes('#')) {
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
      ? launchAcceptsChoice(catalog, model, option, args.effort)
      : !model && catalog.unknownModelLaunchOnlyEfforts?.includes(args.effort) === true
    if (!accepted) {
      return refuse(
        'invalid_argument',
        `Agent ${args.agent} model ${args.model} does not support effort ${args.effort}.`
      )
    }
  }

  const requested: AgentLaunchPreferences = {
    model: args.model,
    ...(args.effort ? { effort: args.effort } : {}),
    ...(args.ultracode ? { ultracode: 'true' } : {})
  }
  if (structuredOnly) {
    return { preferences: requested }
  }
  const resolved = resolveAgentSessionOptionLaunch(args.agent, requested, [], false)
  // OpenCode applies effort in the execution-host config overlay (2.x terminal) or ACP (chat), not CLI argv.
  if (
    resolved.appliedValues.model !== args.model ||
    (args.agent !== 'opencode' && resolved.appliedValues.effort !== args.effort)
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
