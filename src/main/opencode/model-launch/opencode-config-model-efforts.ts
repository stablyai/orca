import { readdir } from 'node:fs/promises'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { MAX_HASHED_CONFIG_BYTES } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { assertJsonTextStructureWithinLimits } from '#shared/json-stream/json-text-structure-limit'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { OPENCODE_DEFAULT_VARIANT, openCodeVariantLabel } from './opencode-model-catalog-listing'
import { openCodeModelConfigFiles, openCodePluginDirectories } from './opencode-model-config-files'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isNonBlankString } from '#shared/validation/non-empty-string'

const CONFIG_JSON_LIMITS = { structuralTokens: 64 * 1024, nestingDepth: 32 } as const
const MAX_EFFORTS_PER_MODEL = 32
const MAX_EFFORT_VALUE_LENGTH = 64
type ModelEffortState = {
  providerId: string
  variants?: Map<string, boolean>
  reasoning?: string[]
}

const isValidEffort = (v: unknown): v is string =>
  isNonBlankString(v) && v.trim().length <= MAX_EFFORT_VALUE_LENGTH

function formatEfforts(levels: readonly string[]): AgentSessionOptionChoice[] {
  const unique = [...new Set(levels)].slice(0, MAX_EFFORTS_PER_MODEL)
  const values = unique.includes(OPENCODE_DEFAULT_VARIANT)
    ? unique
    : [...unique, OPENCODE_DEFAULT_VARIANT]
  return values.map((value) => ({ value, label: openCodeVariantLabel(value) }))
}

function parseJsoncObject(text: string): Record<string, unknown> | null {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  if (Buffer.byteLength(clean, 'utf8') > MAX_HASHED_CONFIG_BYTES) {
    return null
  }
  try {
    assertJsonTextStructureWithinLimits(clean, CONFIG_JSON_LIMITS)
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(clean, errors, { allowTrailingComma: true })
    return errors.length === 0 && isPlainRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function collectProviderEfforts(
  providers: unknown,
  models: Map<string, ModelEffortState>,
  customProviders: Set<string>
): void {
  if (!isPlainRecord(providers)) {
    return
  }
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!providerId || !isPlainRecord(provider)) {
      continue
    }
    if (isNonBlankString(provider.npm) || isNonBlankString(provider.package)) {
      customProviders.add(providerId)
    }
    if (!isPlainRecord(provider.models)) {
      continue
    }
    for (const [modelKey, raw] of Object.entries(provider.models)) {
      if (!modelKey || !isPlainRecord(raw)) {
        continue
      }
      const id = `${providerId}/${modelKey}`
      const state = models.get(id) ?? { providerId }
      let touched = false
      if (Array.isArray(raw.variants)) {
        for (const item of raw.variants) {
          if (isPlainRecord(item) && isValidEffort(item.id)) {
            ;(state.variants ??= new Map()).set(item.id.trim(), true)
            touched = true
          }
        }
      } else if (isPlainRecord(raw.variants)) {
        for (const [variant, cfg] of Object.entries(raw.variants)) {
          if (isValidEffort(variant)) {
            ;(state.variants ??= new Map()).set(
              variant.trim(),
              !(isPlainRecord(cfg) && cfg.disabled === true)
            )
            touched = true
          }
        }
      }
      const caps = isPlainRecord(raw.capabilities) ? raw.capabilities : null
      if (caps && Object.hasOwn(caps, 'reasoning')) {
        const r = caps.reasoning
        if (r === false || (isPlainRecord(r) && r.supported === false)) {
          state.reasoning = []
          touched = true
        } else if (isPlainRecord(r) && r.supported === true && Array.isArray(r.effort)) {
          const levels = r.effort
            .filter(isValidEffort)
            .map((e) => e.trim())
            .slice(0, MAX_EFFORTS_PER_MODEL)
          state.reasoning = r.toggle === true && levels.length > 0 ? ['none', ...levels] : levels
          touched = true
        } else if (r === true || (isPlainRecord(r) && r.supported === true)) {
          delete state.reasoning
        }
      }
      if (touched) {
        models.set(id, state)
      }
    }
  }
}

async function readConfigText(path: string): Promise<string | null> {
  const opened = await openLocalRegularFile(path).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    return opened.stats.size <= MAX_HASHED_CONFIG_BYTES
      ? (
          await readLocalFileBounded(opened.handle, MAX_HASHED_CONFIG_BYTES, opened.stats.size)
        ).toString('utf8')
      : null
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

type OpenCodeConfigReadInput = {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
  configFiles?: ReadonlyMap<string, Buffer>
}

export type OpenCodeListingExpectation = {
  expectedProviders: ReadonlySet<string>
  disabledProviders: ReadonlySet<string>
  enabledProviders: ReadonlySet<string>
  configuredModel?: string
  hasUserPlugins: boolean
}

const ORCA_MANAGED_PLUGIN_PREFIXES = [
  'orca-opencode-status',
  'orca-opencode2-status',
  'orca-opencode-startup-prompt'
]

async function readParsedOpenCodeConfigs(
  input: OpenCodeConfigReadInput
): Promise<Record<string, unknown>[]> {
  const inline = readEnvironmentVariable(input.env, 'OPENCODE_CONFIG_CONTENT')?.trim()
  if (input.configFiles && input.configFiles.size === 0 && !inline) {
    return []
  }
  const texts = input.configFiles
    ? openCodeModelConfigFiles(input).map(
        (file) => input.configFiles?.get(file)?.toString('utf8') ?? null
      )
    : await Promise.all(openCodeModelConfigFiles(input).map(readConfigText))
  const parsed: Record<string, unknown>[] = []
  for (const text of inline ? [...texts, inline] : texts) {
    const config = text ? parseJsoncObject(text) : null
    if (config) {
      parsed.push(config)
    }
  }
  return parsed
}

function isCustomOrModelProvider(provider: Record<string, unknown>): boolean {
  if (
    isNonBlankString(provider.npm) ||
    isNonBlankString(provider.package) ||
    isNonBlankString(provider.api)
  ) {
    return true
  }
  if (
    isPlainRecord(provider.options) &&
    (isNonBlankString(provider.options.baseURL) ||
      isNonBlankString(provider.options.baseUrl) ||
      isNonBlankString(provider.options.apiKey))
  ) {
    return true
  }
  return (
    isPlainRecord(provider.models) &&
    Object.values(provider.models).some((model) => isPlainRecord(model) && model.disabled !== true)
  )
}

function collectExpectedProviders(providers: unknown, target: Set<string>): void {
  if (!isPlainRecord(providers)) {
    return
  }
  for (const [providerId, raw] of Object.entries(providers)) {
    if (!providerId || !isPlainRecord(raw)) {
      continue
    }
    if (raw.disabled === true) {
      target.delete(providerId)
    } else if (isCustomOrModelProvider(raw)) {
      target.add(providerId)
    }
  }
}

function readStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  return value.filter(isNonBlankString).map((entry) => entry.trim())
}

function hasConfiguredPlugins(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0
  }
  return isPlainRecord(value) && Object.keys(value).length > 0
}

function parseConfiguredModelId(value: unknown): string | undefined {
  if (!isNonBlankString(value)) {
    return undefined
  }
  const trimmed = value.trim()
  const hash = trimmed.indexOf('#')
  const base = hash > 0 ? trimmed.slice(0, hash) : trimmed
  const slash = base.indexOf('/')
  return slash > 0 && slash < base.length - 1 ? base : undefined
}

async function hasUserOpenCodePluginFiles(input: OpenCodeConfigReadInput): Promise<boolean> {
  const dirs = openCodePluginDirectories(input)
  const listings = await Promise.all(dirs.map((dir) => readdir(dir).catch((): string[] => [])))
  return listings.some((entries) =>
    entries.some(
      (name) =>
        !name.startsWith('.') &&
        !ORCA_MANAGED_PLUGIN_PREFIXES.some((prefix) => name.startsWith(prefix))
    )
  )
}

/** Reads providers, model and plugin presence from OpenCode config so ACP listing waits when they are missing. */
export async function readOpenCodeListingExpectation(
  input: OpenCodeConfigReadInput
): Promise<OpenCodeListingExpectation> {
  const [configs, hasPluginFiles] = await Promise.all([
    readParsedOpenCodeConfigs(input),
    hasUserOpenCodePluginFiles(input)
  ])
  const expectedProviders = new Set<string>()
  let disabledProviders = new Set<string>()
  let enabledProviders = new Set<string>()
  let configuredModel: string | undefined
  let configuredPlugins = false
  for (const config of configs) {
    collectExpectedProviders(config.provider, expectedProviders)
    collectExpectedProviders(config.providers, expectedProviders)
    const disabled = readStringList(config.disabled_providers)
    if (disabled) {
      disabledProviders = new Set(disabled)
    }
    const enabled = readStringList(config.enabled_providers)
    if (enabled) {
      enabledProviders = new Set(enabled)
    }
    const model = parseConfiguredModelId(config.model)
    if (model) {
      configuredModel = model
    }
    if (hasConfiguredPlugins(config.plugin) || hasConfiguredPlugins(config.plugins)) {
      configuredPlugins = true
    }
  }
  for (const provider of disabledProviders) {
    expectedProviders.delete(provider)
  }
  if (enabledProviders.size > 0) {
    for (const provider of expectedProviders) {
      if (!enabledProviders.has(provider)) {
        expectedProviders.delete(provider)
      }
    }
  }
  if (configuredModel) {
    const provider = configuredModel.slice(0, configuredModel.indexOf('/'))
    if (
      disabledProviders.has(provider) ||
      (enabledProviders.size > 0 && !enabledProviders.has(provider))
    ) {
      configuredModel = undefined
    } else {
      expectedProviders.add(provider)
    }
  }
  return {
    expectedProviders,
    disabledProviders,
    enabledProviders,
    ...(configuredModel ? { configuredModel } : {}),
    hasUserPlugins: configuredPlugins || hasPluginFiles
  }
}

/** Reads per-model effort menus declared in OpenCode 1.x/2.x config files and inline config. */
export async function readOpenCodeConfigModelEfforts(
  input: OpenCodeConfigReadInput
): Promise<ReadonlyMap<string, AgentSessionOptionChoice[]>> {
  const configs = await readParsedOpenCodeConfigs(input)
  const states = new Map<string, ModelEffortState>()
  const custom = new Set<string>()
  for (const config of configs) {
    collectProviderEfforts(config.provider, states, custom)
    collectProviderEfforts(config.providers, states, custom)
  }
  const efforts = new Map<string, AgentSessionOptionChoice[]>()
  for (const [id, state] of states) {
    const enabled = [...(state.variants?.entries() ?? [])].filter(([, on]) => on).map(([k]) => k)
    if (state.reasoning !== undefined) {
      const combined = [
        ...state.reasoning.filter((l) => state.variants?.get(l) !== false),
        ...enabled
      ]
      efforts.set(id, combined.length ? formatEfforts(combined) : [])
    } else if (state.variants?.size && custom.has(state.providerId)) {
      // Built-in providers merge config variants over base levels, so leave them for ACP probing.
      efforts.set(id, enabled.length ? formatEfforts(enabled) : [])
    }
  }
  return efforts
}
