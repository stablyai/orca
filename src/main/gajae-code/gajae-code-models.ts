// GJC's one model option lists presets while a preset runs and models otherwise, and names the same
// preset `<id>` in the first and `gajae-code/<id>` in the second. Orca keeps the second everywhere:
// GJC reserves that provider name, so it can't be a model's.

import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { AcpExtensionRequest } from '../acp/protocol/acp-session-runtime-options'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import { acpSelectChoices } from '../acp/options/acp-select-choices'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  GAJAE_CODE_PRESET_PROVIDER,
  gajaeCodeModelSavesDefault,
  gajaeCodeModelSelection,
  gajaeCodePresetModelId as presetId
} from '#shared/agent-session/options/catalog-providers/gajae-code-model-id'

/** GJC's row for a model no preset describes; it is neither a preset nor a model. */
const CUSTOM_ROW = '__custom__'
const PRESET_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const MAX_PAGES = 100

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

const queryRefusalSchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(false),
    error: z.looseObject({ code: z.string(), message: z.string() })
  })
)
const pageSchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true).optional(),
    page: z.looseObject({
      items: z.array(z.unknown()),
      complete: z.boolean(),
      continuationCursor: z.string().optional()
    })
  })
)
const modelSchema = lazyZodSchema(() =>
  z.looseObject({
    provider: z.string(),
    id: z.string(),
    name: z.string().optional(),
    thinking: z.looseObject({ validLevels: z.array(z.string()) }).optional()
  })
)
const presetSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string(),
    displayName: z.string().optional(),
    available: z.boolean().optional()
  })
)
const activeProviderSchema = lazyZodSchema(() => z.looseObject({ provider: z.string() }))

const isModelOption = (option: SessionConfigOption): option is SelectOption =>
  option.type === 'select' && option.category === 'model'

// GJC's own label is the only sign of which kind its values are; both may contain any text.
const listsPresets = (option: SessionConfigOption): option is SelectOption =>
  isModelOption(option) && option.name === 'Preset'

const lists = (option: SelectOption, value: string): boolean =>
  acpSelectChoices(option).some((choice) => choice.value === value)

export const GAJAE_CODE_MODEL_VALUES: NonNullable<AcpDialect['modelValues']> = {
  toOrca: (options) =>
    options.map((option) => {
      if (!listsPresets(option)) {
        return option
      }
      const toOrca = (value: string) => (value === CUSTOM_ROW ? value : presetId(value))
      return {
        ...option,
        currentValue: toOrca(option.currentValue),
        options: acpSelectChoices(option).map((row) => ({ ...row, value: toOrca(row.value) }))
      }
    }),
  listed: (value, option, listed) =>
    !listed?.some(({ id }) => id === value) &&
    !lists(option, value) &&
    lists(option, presetId(value))
      ? presetId(value)
      : value,
  toWire: (value, option) =>
    listsPresets(option) && value !== CUSTOM_ROW && lists(option, value)
      ? gajaeCodeModelSelection(value).id
      : value,
  partial: (options) => options.some(listsPresets),
  // GJC reads the reserved prefix only as a preset, which it switches for the session alone, even one
  // that became available after its menu was made. It saves any other value its menu does not list as
  // a preset, bare ids included: those may name a model.
  savesDefault: (value, option) =>
    gajaeCodeModelSavesDefault(value) && !(listsPresets(option) && lists(option, value))
}

/** A chat saved under a preset's bare id, as its present menu names that preset. */
export const gajaeCodeListedSelection: NonNullable<AcpDialect['listedSelection']> = (
  { model, ...rest },
  listed
) =>
  model && !listed.some(({ id }) => id === model) && listed.some(({ id }) => id === presetId(model))
    ? { ...rest, model: presetId(model) }
    : null

async function readAll<T>(
  request: AcpExtensionRequest,
  sessionId: string,
  query: string,
  schema: z.ZodType<T>
): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | undefined
  for (let read = 0; read < MAX_PAGES; read++) {
    const answer = await request('_gjc/sdk/query', {
      sessionId,
      query,
      ...(cursor ? { cursor } : {})
    })
    // The SDK can refuse the query inside a successful JSON-RPC result. A refusal has no page.
    const refusal = queryRefusalSchema.safeParse(answer)
    if (refusal.success) {
      const { code, message } = refusal.data.error
      throw new Error(`GJC ${query} refused (${code}): ${message}`)
    }
    const { page } = pageSchema.parse(answer)
    for (const item of page.items) {
      const row = schema.safeParse(item)
      if (row.success) {
        rows.push(row.data)
      }
    }
    if (page.complete) {
      return rows
    }
    cursor = page.continuationCursor
    if (!cursor) {
      break
    }
  }
  throw new Error(`GJC did not finish its ${query} list`)
}

/** Every preset and signed-in model, read without changing what the session runs. */
export async function listGajaeCodeModels(
  request: AcpExtensionRequest,
  sessionId: string
): Promise<AgentSessionModelOption[]> {
  // The first catalog page settles expired logins, so providers are read after it.
  const models = await readAll(request, sessionId, 'models.list', modelSchema)
  const [active, presets] = await Promise.all([
    readAll(request, sessionId, 'providers.list/active', activeProviderSchema),
    readAll(request, sessionId, 'models.profiles.list', presetSchema)
  ])
  const signedIn = new Set(active.map(({ provider }) => provider))
  const rows = new Map<string, AgentSessionModelOption>()
  const add = (id: string, label: string, efforts: readonly string[], preset: boolean): void => {
    rows.set(id, {
      id,
      label,
      isDefault: false,
      efforts: efforts.map((level) => ({ value: level, label: level })),
      ...(preset ? {} : { savesAgentDefault: true as const })
    })
  }
  for (const { id, displayName, available } of presets) {
    if (available !== false) {
      add(presetId(id), displayName ?? id, PRESET_EFFORTS, true)
    }
  }
  // GJC reads a value naming a preset as that preset, so a model of the same name can't be picked.
  const presetNames = new Set(presets.map(({ id }) => id))
  for (const { provider, id, name, thinking } of models) {
    const value = `${provider}/${id}`
    if (
      provider !== GAJAE_CODE_PRESET_PROVIDER &&
      signedIn.has(provider) &&
      !presetNames.has(value)
    ) {
      add(value, name ?? value, thinking?.validLevels ?? [], false)
    }
  }
  return [...rows.values()]
}

/** Whether no provider is signed in, which GJC words like an unpicked model. */
export async function gajaeCodeSignedOut(
  request: AcpExtensionRequest,
  sessionId: string
): Promise<boolean> {
  const active = await readAll(request, sessionId, 'providers.list/active', activeProviderSchema)
  return active.length === 0
}
