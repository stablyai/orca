import type { AgentSessionOptionCatalog, CatalogModel } from './agent-session-option-catalog-types'
import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import {
  CODA_DEFAULT_MODEL_ID,
  parseCodaCatalogModels
} from '../model-catalog/coda-model-catalog-reader'

/**
 * Coda has no `models` subcommand; its catalog lives at ~/.coda/catalog/<hash>.json.
 * The seed lists the model coda's own config runs by default; the disk reader supplies
 * the rest through the probe spec's static listing (no CLI spawn needed).
 */

// Coda's only model selector is --model ID; the separate form is the documented spelling.
const CODA_MODEL_APPLY = agentChoiceCliApply(
  'coda',
  [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
  '--model'
)

/** Seed row matching the model coda's config runs when no --model is sent. */
const CODA_DEFAULT_MODEL: CatalogModel = {
  id: CODA_DEFAULT_MODEL_ID,
  label: 'GLM-5.3-Flash',
  description: "Z.ai's first flash-tier GLM model (globant_dgx)",
  isDefault: true,
  options: []
}

/** Private enrichment-gate parser with option-free rows; the disk reader owns the real parse. */
function parseCodaCatalogOptions(content: string): CatalogModel[] {
  return parseCodaCatalogModels(content).map((model) => ({ ...model, options: [] }))
}

export const CODA_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  // Coda's catalog depends on the account's configured providers; seed the config default and discover the rest from disk.
  models: [CODA_DEFAULT_MODEL],
  modelApply: {
    ...CODA_MODEL_APPLY,
    // Coda's TUI opens its own picker for /model; argv --model is the launch-safe path.
    midSession: { kind: 'unsupported' }
  },
  // The disk catalog is the account's authoritative inventory; retire saved picks it no longer lists.
  discoveredModelsAreAuthoritative: true,
  defaultModelIsCliDefault: true,
  listModels: {
    // No CLI listing exists; the probe spec reads the catalog file instead of spawning a process.
    command: 'coda (catalog file)',
    parse: parseCodaCatalogOptions
  }
}
