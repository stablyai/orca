import {
  MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH,
  MAX_CUSTOM_MODEL_PRICING_ENTRIES,
  MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD,
  customModelPricingEntryKey,
  normalizePricingEndpoint,
  isUnidentifiedPricingModel,
  type CustomModelPricingEntry,
  type CustomModelPricingProvider,
  type UsageAnalyticsProvider
} from '#shared/agent-usage/pricing/custom-model-pricing'
import type { Translate } from '@/i18n/use-translate'

export type ModelPricingDraftRequest = {
  modelId: string
  provider: CustomModelPricingProvider
  endpoint?: string
}

export type ModelPricingFormState = {
  modelId: string
  provider: CustomModelPricingProvider
  endpoint: string
  inputRate: string
  outputRate: string
  cacheReadRate: string
  cacheWriteRate: string
}

export const EMPTY_MODEL_PRICING_FORM: ModelPricingFormState = {
  modelId: '',
  provider: 'all',
  endpoint: '',
  inputRate: '',
  outputRate: '',
  cacheReadRate: '',
  cacheWriteRate: ''
}

export function pricingProviderLabel(provider: CustomModelPricingProvider, t: Translate): string {
  switch (provider) {
    case 'all':
      return t('stats.modelPricing.providerAll', 'All providers')
    case 'claude':
      return t('auto.components.stats.StatsPane.85457c02fe', 'Claude')
    case 'codex':
      return t('auto.components.stats.StatsPane.7d26110cea', 'Codex')
    case 'opencode':
      return t('auto.components.stats.StatsPane.1e696db2f6', 'OpenCode')
    case 'muse':
      return t('auto.lib.agent.catalog.muse_label', 'Muse')
  }
}

export function parsePricingRateField(
  raw: string,
  required: boolean
): number | undefined | 'invalid' {
  const trimmed = raw.trim()
  if (!trimmed) {
    return required ? 'invalid' : undefined
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD) {
    return 'invalid'
  }
  return parsed === 0 ? 0 : parsed
}

export function formatPricingRateUsd(value: number): string {
  if (value === 0) {
    return '$0'
  }
  if (value < 0.0001) {
    return '<$0.0001'
  }
  if (value < 0.01) {
    return `$${Number(value.toFixed(4))}`
  }
  return `$${Number(value.toFixed(3))}`
}

export type ValidatedModelPricingResult =
  | { ok: true; entry: CustomModelPricingEntry }
  | { ok: false; error: string; focusModelInput?: boolean }

export function validateModelPricingForm(
  form: ModelPricingFormState,
  existingEntries: readonly CustomModelPricingEntry[],
  editingKey: string | null,
  t: Translate
): ValidatedModelPricingResult {
  const modelId = form.modelId.trim()
  if (!modelId || isUnidentifiedPricingModel(modelId)) {
    return {
      ok: false,
      focusModelInput: true,
      error: t(
        'stats.modelPricing.errorModelRequired',
        'Enter the exact model identifier shown in usage records.'
      )
    }
  }
  if (modelId.length > MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH) {
    return {
      ok: false,
      focusModelInput: true,
      error: t(
        'stats.modelPricing.errorModelTooLong',
        'Model identifier must be {{max}} characters or fewer.',
        { max: MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH }
      )
    }
  }

  const trimmedEndpoint = form.endpoint.trim()
  const endpoint = normalizePricingEndpoint(trimmedEndpoint)
  if (trimmedEndpoint.length > 0 && endpoint === undefined) {
    return {
      ok: false,
      error: t(
        'stats.modelPricing.errorInvalidEndpoint',
        'Endpoint prefix must be valid and {{max}} characters or fewer.',
        { max: MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH }
      )
    }
  }

  const inputRate = parsePricingRateField(form.inputRate, true)
  const outputRate = parsePricingRateField(form.outputRate, true)
  const cacheReadRate = parsePricingRateField(form.cacheReadRate, false)
  const cacheWriteRate = parsePricingRateField(form.cacheWriteRate, false)
  if (
    inputRate === 'invalid' ||
    inputRate === undefined ||
    outputRate === 'invalid' ||
    outputRate === undefined ||
    cacheReadRate === 'invalid' ||
    cacheWriteRate === 'invalid'
  ) {
    return {
      ok: false,
      error: t(
        'stats.modelPricing.errorInvalidRate',
        'Rates must be non-negative USD numbers per 1 million tokens (enter 0 for an explicitly free model).'
      )
    }
  }

  const entry: CustomModelPricingEntry = {
    modelId,
    provider: form.provider,
    ...(endpoint ? { endpoint } : {}),
    inputPerMillionUsd: inputRate,
    outputPerMillionUsd: outputRate,
    ...(cacheReadRate !== undefined ? { cacheReadPerMillionUsd: cacheReadRate } : {}),
    ...(cacheWriteRate !== undefined ? { cacheWritePerMillionUsd: cacheWriteRate } : {})
  }
  const nextKey = customModelPricingEntryKey(entry)
  const replacesExisting =
    (editingKey !== null &&
      existingEntries.some((item) => customModelPricingEntryKey(item) === editingKey)) ||
    existingEntries.some((item) => customModelPricingEntryKey(item) === nextKey)
  if (!replacesExisting && existingEntries.length >= MAX_CUSTOM_MODEL_PRICING_ENTRIES) {
    return {
      ok: false,
      error: t(
        'stats.modelPricing.errorMaxEntries',
        'You can configure at most {{max}} custom pricing overrides. Remove one before adding another.',
        { max: MAX_CUSTOM_MODEL_PRICING_ENTRIES }
      )
    }
  }

  return { ok: true, entry }
}

export function pricingFormFromEntry(entry: CustomModelPricingEntry): ModelPricingFormState {
  return {
    modelId: entry.modelId,
    provider: entry.provider,
    endpoint: entry.endpoint ?? '',
    inputRate: String(entry.inputPerMillionUsd),
    outputRate: String(entry.outputPerMillionUsd),
    cacheReadRate:
      entry.cacheReadPerMillionUsd !== undefined ? String(entry.cacheReadPerMillionUsd) : '',
    cacheWriteRate:
      entry.cacheWritePerMillionUsd !== undefined ? String(entry.cacheWritePerMillionUsd) : ''
  }
}

export function draftFromObservedModel(
  modelId: string,
  provider: UsageAnalyticsProvider
): ModelPricingDraftRequest {
  if (provider === 'opencode') {
    const slashIndex = modelId.indexOf('/')
    if (slashIndex > 0 && slashIndex < modelId.length - 1) {
      return {
        provider,
        endpoint: modelId.slice(0, slashIndex),
        modelId: modelId.slice(slashIndex + 1)
      }
    }
  }
  return { modelId, provider }
}
