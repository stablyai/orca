import {
  MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD,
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
  if (value < 0.01) {
    return `$${Number(value.toFixed(4))}`
  }
  return `$${Number(value.toFixed(3))}`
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
