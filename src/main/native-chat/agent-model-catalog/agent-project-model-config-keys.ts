import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { parse as parseYaml } from 'yaml'
import type { AgentModelCatalogConfiguredChoice } from './agent-model-catalog-configured-row'

// Permissions/hooks/MCP config does not invalidate defaults unless it can change models or efforts.

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function setsAny(table: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => table[key] !== undefined)
}

// Duplicate-key checks and alias resolution are quadratic, and only key presence matters here.
const YAML_OPTIONS = { uniqueKeys: false, maxAliasCount: 0, logLevel: 'error' } as const

const OPENCODE_MODEL_KEYS = [
  'model',
  'default_agent',
  'provider',
  'providers',
  'enabled_providers',
  'disabled_providers'
] as const
const OPENCODE_AGENT_TABLES = ['agent', 'agents', 'mode'] as const
const OPENCODE_AGENT_MODEL_KEYS = ['model', 'variant', 'disable'] as const

/** Treat malformed JSONC as a possible model override. */
export function openCodeConfigMayPickModel(text: string): boolean {
  const errors: ParseError[] = []
  const config = record(parseJsonc(text, errors, { allowTrailingComma: true }))
  if (errors.length > 0 || !config) {
    return true
  }
  if (setsAny(config, OPENCODE_MODEL_KEYS)) {
    return true
  }
  return OPENCODE_AGENT_TABLES.some((key) => {
    if (config[key] === undefined) {
      return false
    }
    const agents = record(config[key])
    return (
      agents === null ||
      Object.values(agents).some((agent) => {
        const table = record(agent)
        return table === null || setsAny(table, OPENCODE_AGENT_MODEL_KEYS)
      })
    )
  })
}

/** Treat unreadable agent frontmatter as a possible model override. */
export function openCodeAgentFileMayPickModel(text: string): boolean {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) {
    return false
  }
  try {
    const frontmatter = record(parseYaml(match[1] ?? '', YAML_OPTIONS))
    return frontmatter !== null && setsAny(frontmatter, OPENCODE_AGENT_MODEL_KEYS)
  } catch {
    return true
  }
}

const OMP_MODEL_SETTINGS = [
  'modelRoles',
  'enabledModels',
  'disabledProviders',
  'modelProviderOrder',
  'modelTags',
  'providers',
  'defaultThinkingLevel',
  'defaultModel',
  'defaultProvider'
] as const

function setsOmpModelSetting(settings: Record<string, unknown>): boolean {
  return Object.keys(settings).some((key) =>
    OMP_MODEL_SETTINGS.some((setting) => key === setting || key.startsWith(`${setting}.`))
  )
}

/** Treat unparseable project settings as possible model/thinking-level overrides. */
export function ompSettingsMayPickModel(text: string, format: 'json' | 'yaml' | 'toml'): boolean {
  let settings: Record<string, unknown> | null
  try {
    const parsed: unknown =
      format === 'json'
        ? JSON.parse(text)
        : format === 'yaml'
          ? parseYaml(text, YAML_OPTIONS)
          : parseToml(text)
    settings = parsed === null && format === 'yaml' ? {} : record(parsed)
  } catch {
    return true
  }
  return settings === null || setsOmpModelSetting(settings)
}

// Project extensions can register providers or change the model themselves.
const PI_MODEL_SETTINGS = [
  'defaultProvider',
  'defaultModel',
  'defaultThinkingLevel',
  'modelThinkingLevels',
  'enabledModels',
  'extensions',
  'packages'
] as const

export function piSettingsMayPickModel(text: string): boolean {
  // Match Pi's BOM and empty-file handling.
  const body = text.replace(/^\uFEFF/, '').trim()
  if (body === '') {
    return false
  }
  let settings: Record<string, unknown> | null
  try {
    settings = record(JSON.parse(body))
  } catch {
    return true
  }
  return settings === null || setsAny(settings, PI_MODEL_SETTINGS)
}

/** Treat malformed project settings as a possible model override. */
function jsonSettingsMayPickModel(text: string, keys: readonly string[]): boolean {
  const errors: ParseError[] = []
  const settings = record(parseJsonc(text, errors, { allowTrailingComma: true }))
  return errors.length > 0 || settings === null || setsAny(settings, keys)
}

// Droid accepts both top-level defaults and a nested sessionDefaultSettings object.
const DROID_MODEL_SETTINGS = [
  'model',
  'reasoningEffort',
  'sessionDefaultSettings',
  'customModels',
  'modelPolicy'
] as const

export function droidSettingsMayPickModel(text: string): boolean {
  return jsonSettingsMayPickModel(text, DROID_MODEL_SETTINGS)
}

/** No model in valid settings retires a default. An unverified report leaves it alone. */
export function confirmedDroidChoice(
  text: string,
  choice: AgentModelCatalogConfiguredChoice | null
): AgentModelCatalogConfiguredChoice | null | undefined {
  const errors: ParseError[] = []
  const settings = record(parseJsonc(text, errors, { allowTrailingComma: true }))
  if (errors.length || !settings) {
    return undefined
  }
  const session: Record<string, unknown> | null =
    settings.sessionDefaultSettings === undefined ? {} : record(settings.sessionDefaultSettings)
  if (!session) {
    return undefined
  }
  const efforts = [settings.reasoningEffort, session.reasoningEffort].filter(
    (value) => value !== undefined
  )
  if (efforts.some((value) => typeof value !== 'string' || value !== efforts[0])) {
    return undefined
  }
  const models = [settings.model, session.model].filter((value) => value !== undefined)
  if (!models.length) {
    return null
  }
  if (
    !choice?.modelId.trim() ||
    models.some((value) => value !== choice.modelId) ||
    (efforts.length > 0 && efforts[0] !== choice.effort)
  ) {
    return undefined
  }
  return { modelId: choice.modelId, effort: efforts.length ? choice.effort : null }
}

// Cursor's model and its per-model effort parameters.
const CURSOR_MODEL_SETTINGS = ['model', 'selectedModel', 'modelParameters'] as const

export function cursorCliConfigMayPickModel(text: string): boolean {
  return jsonSettingsMayPickModel(text, CURSOR_MODEL_SETTINGS)
}

const COPILOT_MODEL_SETTINGS = ['model', 'autoTier'] as const

export function copilotSettingsMayPickModel(text: string): boolean {
  return jsonSettingsMayPickModel(text, COPILOT_MODEL_SETTINGS)
}
