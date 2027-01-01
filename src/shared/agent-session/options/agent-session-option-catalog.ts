import { DSH_LAUNCH_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-dsh'
import {
  OPENCODE_LAUNCH_OPTION_CATALOG,
  OPENCODE2_LAUNCH_OPTION_CATALOG
} from './catalog-providers/agent-session-option-catalog-opencode'
import { CODEBUDDY_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-codebuddy'
import { COPILOT_LAUNCH_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-copilot'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { ANTIGRAVITY_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-antigravity'
import {
  CLAUDE_SESSION_OPTION_CATALOG,
  CODEX_SESSION_OPTION_CATALOG
} from './catalog-providers/agent-session-option-catalog-claude-codex'
import {
  CURSOR_SESSION_OPTION_CATALOG,
  GEMINI_SESSION_OPTION_CATALOG
} from './catalog-providers/agent-session-option-catalog-gemini-cursor'
import { GROK_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-grok'
import { MUSE_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-muse'
import { OMP_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-omp'
import { PI_LAUNCH_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-pi'
import { agentChoiceCliApply } from '../../agent-launch/choices/agent-choice-cli-apply'
import type {
  AgentSessionOptionCatalog,
  AgentSessionOptionCatalogMap,
  CatalogModel,
  CatalogOption
} from './catalog-providers/agent-session-option-catalog-types'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import { optionCatalogAgent } from './option-catalog-agent'

const CATALOGS: AgentSessionOptionCatalogMap = {
  antigravity: ANTIGRAVITY_SESSION_OPTION_CATALOG,
  claude: CLAUDE_SESSION_OPTION_CATALOG,
  codebuddy: CODEBUDDY_SESSION_OPTION_CATALOG,
  codex: CODEX_SESSION_OPTION_CATALOG,
  gemini: GEMINI_SESSION_OPTION_CATALOG,
  cursor: CURSOR_SESSION_OPTION_CATALOG,
  grok: GROK_SESSION_OPTION_CATALOG,
  muse: MUSE_SESSION_OPTION_CATALOG,
  omp: OMP_SESSION_OPTION_CATALOG,
  trae: {
    supportsWorkerLaunchPreferences: true,
    models: [],
    modelApply: agentChoiceCliApply(
      'trae',
      [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
      '-m'
    ),
    discoveredModelsAreAuthoritative: true
  }
}

export function getAgentSessionOptionCatalog(agent: AgentType): AgentSessionOptionCatalog | null {
  return CATALOGS[optionCatalogAgent(agent)] ?? null
}

export function findCatalogModel(
  catalog: AgentSessionOptionCatalog,
  modelId: string
): CatalogModel | undefined {
  return catalog.models.find((model) => model.id === modelId)
}

export function findCatalogOption(
  model: CatalogModel | undefined,
  optionId: string
): CatalogOption | undefined {
  return model?.options.find((option) => option.id === optionId)
}

/** Merge live rows over the static seed while retaining cataloged option mappings. */
export function mergeCatalogModels(
  seed: readonly CatalogModel[],
  discovered: readonly CatalogModel[]
): CatalogModel[] {
  const discoveredById = new Map(discovered.map((model) => [model.id, model]))
  const merged = seed.map((model) => {
    const live = discoveredById.get(model.id)
    if (!live) {
      return model
    }
    discoveredById.delete(model.id)
    return { ...model, ...live, options: model.options }
  })
  return [...merged, ...discoveredById.values()]
}

/** Discovery controls membership; retain seed option menus. Unseeded models inherit default-seed global CLI flags so their picker stays available. */
export function mergeDiscoveredAuthoritativeModels(
  seed: readonly CatalogModel[],
  discovered: readonly CatalogModel[]
): CatalogModel[] {
  const inheritedOptions = (seed.find((model) => model.isDefault) ?? seed[0])?.options ?? []
  return discovered.map((disc) => {
    const seedMatch = seed.find((model) => model.id === disc.id)
    const { isDefault: _seeded, ...merged } = seedMatch
      ? { ...seedMatch, ...disc, options: seedMatch.options }
      : { ...disc, options: inheritedOptions }
    // Use the probe's current CLI default; a release-frozen seed mislabels changed account defaults.
    return disc.isDefault ? { ...merged, isDefault: true } : merged
  })
}

export function sessionOptionValueIsValid(value: unknown): value is SessionOptionValue {
  return typeof value === 'string' || typeof value === 'boolean'
}

export function getAgentSessionOptionLaunchCatalog(
  agent: AgentType
): AgentSessionOptionCatalog | null {
  if (agent === 'minimax-code' || agent === 'zcode') {
    return { supportsWorkerLaunchPreferences: true, models: [], modelApply: {} }
  }
  return agent === 'copilot'
    ? COPILOT_LAUNCH_OPTION_CATALOG
    : agent === 'opencode'
      ? OPENCODE_LAUNCH_OPTION_CATALOG
      : agent === 'opencode2'
        ? OPENCODE2_LAUNCH_OPTION_CATALOG
        : agent === 'pi'
          ? PI_LAUNCH_OPTION_CATALOG
          : agent === 'dsh'
            ? DSH_LAUNCH_OPTION_CATALOG
            : getAgentSessionOptionCatalog(agent)
}
