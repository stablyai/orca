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

export function launchTimeModelSelectionRefusal(agent: TuiAgent): string {
  return `Agent ${agent} does not support launch-time model selection. Omit --model to run the model from its own config.`
}

/** Why a terminal launch cannot carry model/effort for this agent, or undefined when the terminal
 *  launch arguments can apply them: an agent without a launch catalog never takes one, and a
 *  structured-only catalog applies its choice in Chat mode only. */
export function terminalLaunchPreferencesRefusal(agent: TuiAgent): string | undefined {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog?.supportsWorkerLaunchPreferences) {
    return launchTimeModelSelectionRefusal(agent)
  }
  if (!catalog.modelApply.launchArgs) {
    return structuredOnlyModelLaunchRefusal(agent)
  }
  return undefined
}

export function checkAgentLaunchModelPreferences(args: {
  agent: TuiAgent
  /** OpenCode model choices need a fresh terminal on a supported execution host. */
  openCodeModelLaunchSupported?: boolean
  createsWorktree?: boolean
  surface?: AgentLaunchSurface
  model?: string
  effort?: string
  /** A preference carried from a bot or a retried worker, not an explicit --model. */
  inheritedLaunchPreferences?: boolean
}): AgentLaunchModelPreferenceCheck {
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
    // A bot's own launch was already checked when the owner saved it; an ACP worker still takes
    // the model after its session starts (Cline's picker, for one). Only an explicit --model
    // needs a static launch catalog. Terminal mode drops inherited preferences in settling.
    if (args.inheritedLaunchPreferences && args.surface !== 'terminal') {
      return {
        preferences: {
          model: args.model,
          ...(args.effort ? { effort: args.effort } : {})
        }
      }
    }
    return refuse('invalid_argument', launchTimeModelSelectionRefusal(args.agent))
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
    ...(args.effort ? { effort: args.effort } : {})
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
