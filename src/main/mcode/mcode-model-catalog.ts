import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import type { CatalogModel } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  MCODE_DEFAULT_MODEL_ID,
  MCODE_SESSION_OPTION_CATALOG
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-mcode'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { resolveMcodeDataDir } from '../../shared/agent-launch/environment/mcode-data-dir'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { MCODE_DIALECT } from '../acp/acp-dialects/mcode-dialect'
import type { AcpModelConfigInput } from '../acp/discovery/acp-model-discovery-policy'
import type { ModelInfo } from '../acp/generated/acp-protocol.generated'
import { acpModelMenuModels } from '../acp/options/acp-model-menu'

// mcode reads a field only when it has the type it expects.
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined)

const modelSchema = lazyZodSchema(() =>
  z.looseObject({
    name: optional(z.string()),
    enabled: optional(z.boolean()),
    variants: optional(z.record(z.string(), z.unknown())),
    thinking: optional(
      z.looseObject({
        effortOptions: optional(z.array(z.string())),
        defaultEffort: optional(z.string())
      })
    ),
    thinking_config: optional(
      z.looseObject({ mode: optional(z.string()), default_value: optional(z.string()) })
    )
  })
)
const providerSchema = lazyZodSchema(() =>
  z.looseObject({
    models: optional(z.record(z.string(), modelSchema)),
    model_order: optional(z.array(z.string())),
    enabled: optional(z.boolean()),
    withdrawn: optional(z.boolean()),
    options: optional(z.looseObject({ baseURL: optional(z.string()) }))
  })
)
const configSchema = lazyZodSchema(() =>
  z.looseObject({
    defaultModel: optional(z.string()),
    defaultModelVariant: optional(z.string()),
    provider: optional(z.record(z.string(), providerSchema)),
    custom_provider: optional(z.record(z.string(), providerSchema))
  })
)

type McodeConfig = z.infer<typeof configSchema>
type McodeConfigModel = z.infer<typeof modelSchema>
type McodeConfigProvider = z.infer<typeof providerSchema>

const OFFICIAL_PROVIDER = 'minimax'
const CUSTOM_PROVIDER_PREFIX = 'custom_provider:'
const OFFICIAL_GATEWAY_ORIGINS = new Set(
  ['agent.minimaxi.com', 'agent.minimax.io', 'agent.minimax.cn'].map((host) => `https://${host}`)
)
const THINKING_MODES = ['switchable', 'forced_on', 'forced_off', 'hidden'] as const
const THINKING_VARIANTS = new Set(['thinking', 'none-thinking', ''])

/** A model as its config states it, before mcode flattens it; `''` is the `none-thinking` variant. */
type McodeModel = {
  providerId: string
  modelId: string
  name: string
  variants: string[]
  thinking?: (typeof THINKING_MODES)[number]
  /** Whether a thinking switch thinks until a pick says otherwise. */
  thinksByDefault?: boolean
  effortOptions: string[]
  defaultEffort?: string
}

/** Mirrors mcode: `thinking_config` states the switch; a custom model with effort levels and no switch is forced on. */
function configThinking(model: McodeConfigModel, custom: boolean): McodeModel['thinking'] {
  const mode = THINKING_MODES.find((candidate) => candidate === model.thinking_config?.mode)
  return mode ?? (custom && model.thinking?.effortOptions?.length ? 'forced_on' : undefined)
}

function configModel(
  providerId: string,
  modelId: string,
  model: McodeConfigModel,
  custom: boolean
): McodeModel {
  return {
    providerId,
    modelId,
    name: model.name ?? modelId,
    variants: [
      ...new Set(
        Object.entries(model.variants ?? {})
          .filter(([, variant]) => !isDisabled(variant))
          .map(([name]) => (name === 'none-thinking' ? '' : name))
      )
    ],
    thinking: configThinking(model, custom),
    thinksByDefault: model.thinking_config?.default_value === 'true',
    effortOptions: model.thinking?.effortOptions ?? [],
    defaultEffort: model.thinking?.defaultEffort
  }
}

function isDisabled(variant: unknown): boolean {
  return (
    typeof variant === 'object' &&
    variant !== null &&
    'disabled' in variant &&
    variant.disabled === true
  )
}

/** Mirrors mcode: the variants a model lists, by its thinking mode; one entry is named without its variant. */
function listedVariants(model: McodeModel): string[] {
  const kept =
    model.thinking === 'forced_on'
      ? model.variants.filter((variant) => variant !== '')
      : model.thinking === 'forced_off'
        ? model.variants.filter((variant) => variant !== 'thinking')
        : model.thinking === 'hidden'
          ? model.variants.filter((variant) => variant !== '' && variant !== 'thinking')
          : model.variants
  return kept.length > 1 ? kept : []
}

/** Mirrors mcode's `session/new` entries: a thinking switch lists `#thinking` beside `#none-thinking`. */
function sessionEntries(model: McodeModel): ModelInfo[] {
  const variants = listedVariants(model)
  return (variants.length > 0 ? variants : [undefined]).map((variant) => {
    const off = variant === ''
    const efforts = model.thinking === 'forced_off' || off ? [] : model.effortOptions
    return {
      modelId: `${model.providerId}/${model.modelId}${variant === undefined ? '' : `#${off ? 'none-thinking' : variant}`}`,
      name: variant ? `${model.name} · ${variant}` : model.name,
      _meta: {
        'minimax-code/model': {
          providerId: model.providerId,
          modelId: model.modelId,
          ...(model.thinking || efforts.length > 0
            ? {
                thinking: {
                  ...(model.thinking ? { mode: model.thinking } : {}),
                  ...(efforts.length > 0 ? { effortOptions: efforts } : {}),
                  ...(model.defaultEffort && efforts.includes(model.defaultEffort)
                    ? { defaultEffort: model.defaultEffort }
                    : {})
                }
              }
            : {})
        }
      }
    }
  })
}

/** The models mcode ships built in. */
const SHIPPED = MCODE_SESSION_OPTION_CATALOG.models

/** A shipped model as its sessions list it: an on/off row is a thinking switch, any other always thinks. */
function shippedModel(shipped: CatalogModel): McodeModel {
  const modelId = shipped.id.slice(shipped.id.indexOf('/') + 1)
  const effort = shipped.options.find((option) => option.id === 'effort')
  const select = effort?.kind.type === 'select' ? effort.kind : undefined
  const effortOptions = select?.choices.map((choice) => choice.value) ?? []
  const stated = {
    providerId: OFFICIAL_PROVIDER,
    modelId,
    name: modelId,
    effortOptions,
    ...(select ? { defaultEffort: select.defaultValue } : {})
  }
  // mcode's built-in M3 thinks by default.
  return effortOptions.includes('on') && effortOptions.includes('off')
    ? { ...stated, variants: ['', 'thinking'], thinking: 'switchable', thinksByDefault: true }
    : { ...stated, variants: [], thinking: 'forced_on' }
}

/** Mirrors mcode: a provider's enabled models, those its `model_order` names first. */
function enabledModels(provider: McodeConfigProvider | undefined): [string, McodeConfigModel][] {
  const order = provider?.model_order ?? []
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  return Object.entries(provider?.models ?? {})
    .filter(([, model]) => model.enabled !== false)
    .sort(([a], [b]) => rank(a) - rank(b))
}

/** The official models are those the config names, else what mcode ships: mcode fetches its catalog into
 *  `config.yaml` between releases, so it outgrows any list shipped here. */
function officialModels(config: McodeConfig | null): McodeModel[] {
  const official = config?.provider?.[OFFICIAL_PROVIDER]
  if (!official?.models) {
    return SHIPPED.map(shippedModel)
  }
  return enabledModels(official).map(([modelId, entry]) => {
    const shipped = SHIPPED.find((model) => model.id === `${OFFICIAL_PROVIDER}/${modelId}`)
    // The config restages a shipped model only where it states how the model thinks.
    return shipped && !(entry.thinking_config || entry.thinking || entry.variants)
      ? shippedModel(shipped)
      : configModel(OFFICIAL_PROVIDER, modelId, entry, false)
  })
}

/** mcode's migrated copy of the official provider: `minimax-legacy` and its numbered aliases, where it names
 *  no base URL or an official gateway. mcode resolves it to official models only. */
function isOfficialAlias(key: string, provider: McodeConfigProvider): boolean {
  if (!/^minimax-legacy(?:-\d+)?$/.test(key)) {
    return false
  }
  const baseURL = provider.options?.baseURL
  if (!baseURL) {
    return true
  }
  try {
    const url = new URL(baseURL)
    return !url.username && !url.password && OFFICIAL_GATEWAY_ORIGINS.has(url.origin.toLowerCase())
  } catch {
    return false
  }
}

/** Mirrors mcode: a disabled or withdrawn provider serves no model, and a migrated copy only official ones. */
function customModels(config: McodeConfig | null): McodeModel[] {
  return Object.entries(config?.custom_provider ?? {}).flatMap(([key, provider]) => {
    if (
      provider.enabled === false ||
      provider.withdrawn === true ||
      isOfficialAlias(key, provider)
    ) {
      return []
    }
    return enabledModels(provider).map(([modelId, model]) =>
      configModel(`${CUSTOM_PROVIDER_PREFIX}${key}`, modelId, model, true)
    )
  })
}

/** The row mcode runs first: the one `defaultModel` names, with its `defaultModelVariant`, else the first of
 *  `model_order` it serves, else its shipped default, else the first listed. */
function defaultRowId(
  config: McodeConfig | null,
  rows: readonly AgentSessionModelOption[]
): string | undefined {
  const official = (modelId: string) => `${OFFICIAL_PROVIDER}/${modelId}`
  const named = (config?.defaultModel ?? '').trim()
  // mcode reads a variant from its own key: a `#variant` inside `defaultModel`, or a bare model id, names none.
  const valid = named.includes('/') && !named.includes('#')
  // A default naming a migrated legacy copy runs the official model of that name.
  const legacy = Object.entries(config?.custom_provider ?? {}).find(
    ([key, provider]) =>
      named.startsWith(`${CUSTOM_PROVIDER_PREFIX}${key}/`) && isOfficialAlias(key, provider)
  )
  const row = (reference: string) =>
    rows.find(
      (row) =>
        row.id === (legacy ? official(reference.slice(reference.indexOf('/') + 1)) : reference)
    )?.id
  const variant = config?.defaultModelVariant?.trim()
  return (
    (valid && variant ? row(`${named}#${variant}`) : undefined) ??
    (valid ? row(named) : undefined) ??
    config?.provider?.[OFFICIAL_PROVIDER]?.model_order
      ?.map(official)
      .find((id) => rows.some((row) => row.id === id)) ??
    rows.find((row) => row.id === MCODE_DEFAULT_MODEL_ID)?.id ??
    rows[0]?.id
  )
}

/** The rows a chat's picker lists for these `session/new` entries, built as the chat builds them. */
function pickerRows(entries: readonly ModelInfo[]): AgentSessionModelOption[] {
  return acpModelMenuModels({
    dialect: MCODE_DIALECT,
    modelOption: null,
    effortOption: null,
    state: { availableModels: [...entries], currentModelId: entries[0]?.modelId ?? '' },
    currentModel: undefined
  })
}

/** The effort a default thinking switch starts on, as mcode resolves it: the variant `defaultModelVariant`
 *  names, else whether the model thinks by default. */
function switchDefaultEffort(model: McodeModel, stated: string | undefined): 'on' | 'off' {
  const variant =
    stated !== undefined && THINKING_VARIANTS.has(stated)
      ? stated
      : model.thinksByDefault
        ? 'thinking'
        : ''
  return variant === 'thinking' ? 'on' : 'off'
}

/** The models mcode's config names, as a chat's picker lists them; no config lists what mcode ships. */
export function mcodeConfigModelCatalog(config: McodeConfig | null): AgentSessionModelOption[] {
  const models = [...officialModels(config), ...customModels(config)]
  const entries = models.flatMap(sessionEntries)
  const rows = pickerRows(entries)
  const defaultId = defaultRowId(config, rows)
  // A thinking pair is one row whose effort is whether it thinks.
  const listed = new Set(entries.map((entry) => entry.modelId))
  const switchRow = models.find(
    (model) =>
      `${model.providerId}/${model.modelId}` === defaultId &&
      listed.has(`${defaultId}#thinking`) &&
      listed.has(`${defaultId}#none-thinking`)
  )
  const effort = switchRow && switchDefaultEffort(switchRow, config?.defaultModelVariant?.trim())
  return rows.map((row) =>
    row.id !== defaultId
      ? { ...row, isDefault: false }
      : {
          ...row,
          isDefault: true,
          ...(effort ? { defaultEffort: effort, declaredDefaultEffort: effort } : {})
        }
  )
}

/** mcode treats an unreadable config as none. */
export function parseMcodeConfig(content: string | null): McodeConfig | null {
  let document: unknown = null
  try {
    document = content === null ? null : parseYaml(content)
  } catch {
    // A parse error quotes the file, which can hold credentials.
    return null
  }
  const parsed = configSchema.safeParse(document)
  return parsed.success ? parsed.data : null
}

/** `config.yaml` of the account home a chat launches on. */
export function mcodeConfigFile(env: NodeJS.ProcessEnv): string {
  return join(resolveMcodeDataDir(env), 'config.yaml')
}

/** The models `config.yaml` names, read only; a file that could not be read lists what mcode ships. The rows come
 *  from the bytes the launch stamp hashed, so the ones cached under that stamp are that file's. */
export async function readMcodeModelCatalog(
  input: AcpModelConfigInput
): Promise<AgentSessionModelOption[]> {
  const file = mcodeConfigFile(input.env)
  const content = input.configFiles
    ? (input.configFiles.get(file)?.toString('utf8') ?? null)
    : await readFile(file, 'utf8').catch(() => null)
  return mcodeConfigModelCatalog(parseMcodeConfig(content))
}
