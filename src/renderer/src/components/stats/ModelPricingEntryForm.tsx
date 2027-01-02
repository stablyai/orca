import type { RefObject } from 'react'
import { CUSTOM_MODEL_PRICING_PROVIDERS } from '#shared/agent-usage/pricing/custom-model-pricing'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import {
  parsePricingRateField,
  pricingProviderLabel,
  type ModelPricingFormState
} from './model-pricing-form'

type ModelPricingEntryFormProps = {
  form: ModelPricingFormState
  editing: boolean
  saving: boolean
  error: string | null
  modelInputRef: RefObject<HTMLInputElement | null>
  onFormChange: (updater: (previous: ModelPricingFormState) => ModelPricingFormState) => void
  onCancelEdit: () => void
  onSubmit: (event: React.FormEvent) => void
}

export function ModelPricingEntryForm({
  form,
  editing,
  saving,
  error,
  modelInputRef,
  onFormChange,
  onCancelEdit,
  onSubmit
}: ModelPricingEntryFormProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <form onSubmit={onSubmit}>
      <fieldset
        disabled={saving}
        className="space-y-4 rounded-lg border border-border/60 bg-card/30 p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {editing
              ? t('stats.modelPricing.editEntryHeading', 'Edit pricing override')
              : t('stats.modelPricing.addEntryHeading', 'Add pricing override')}
          </h4>
          {editing ? (
            <Button type="button" variant="ghost" size="xs" onClick={onCancelEdit}>
              {t('stats.modelPricing.cancelEdit', 'Cancel edit')}
            </Button>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="custom-pricing-model-id" variant="dialog-field">
              {t('stats.modelPricing.modelIdLabel', 'Model identifier')}
            </Label>
            <Input
              ref={modelInputRef}
              id="custom-pricing-model-id"
              variant="code"
              value={form.modelId}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, modelId: event.target.value }))
              }
              placeholder={t('stats.modelPricing.modelIdPlaceholder', 'gpt-6-astra')}
              aria-invalid={error !== null && !form.modelId.trim()}
            />
            <p className="text-2xs text-muted-foreground">
              {t(
                'stats.modelPricing.modelIdHelp',
                'Exact model ID reported in usage records (for example, gpt-6-astra).'
              )}
            </p>
          </div>

          <PricingProviderField form={form} onFormChange={onFormChange} />

          <div className="space-y-1.5">
            <Label htmlFor="custom-pricing-endpoint" variant="dialog-field">
              {t('stats.modelPricing.endpointLabel', 'Route / endpoint prefix (optional)')}
            </Label>
            <Input
              id="custom-pricing-endpoint"
              variant="code"
              value={form.endpoint}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, endpoint: event.target.value }))
              }
              placeholder={t('stats.modelPricing.endpointPlaceholder', 'openrouter')}
            />
            <p className="text-2xs text-muted-foreground">
              {t(
                'stats.modelPricing.endpointHelp',
                'Matches <prefix>/<model> records when routes have different rates.'
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="custom-pricing-input-rate" variant="dialog-field">
              {t('stats.modelPricing.inputRateLabel', 'Input (USD / 1M tokens)')}
            </Label>
            <Input
              id="custom-pricing-input-rate"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={form.inputRate}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, inputRate: event.target.value }))
              }
              placeholder="10"
              aria-invalid={
                error !== null && parsePricingRateField(form.inputRate, true) === 'invalid'
              }
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="custom-pricing-output-rate" variant="dialog-field">
              {t('stats.modelPricing.outputRateLabel', 'Output (USD / 1M tokens)')}
            </Label>
            <Input
              id="custom-pricing-output-rate"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={form.outputRate}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, outputRate: event.target.value }))
              }
              placeholder="50"
              aria-invalid={
                error !== null && parsePricingRateField(form.outputRate, true) === 'invalid'
              }
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="custom-pricing-cache-read" variant="dialog-field">
              {t('stats.modelPricing.cacheReadRateLabel', 'Cache read (USD / 1M tokens, optional)')}
            </Label>
            <Input
              id="custom-pricing-cache-read"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={form.cacheReadRate}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, cacheReadRate: event.target.value }))
              }
              placeholder={t('stats.modelPricing.defaultsToInput', 'Defaults to input rate')}
              aria-invalid={
                error !== null && parsePricingRateField(form.cacheReadRate, false) === 'invalid'
              }
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="custom-pricing-cache-write" variant="dialog-field">
              {t(
                'stats.modelPricing.cacheWriteRateLabel',
                'Cache write (USD / 1M tokens, optional)'
              )}
            </Label>
            <Input
              id="custom-pricing-cache-write"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={form.cacheWriteRate}
              onChange={(event) =>
                onFormChange((prev) => ({ ...prev, cacheWriteRate: event.target.value }))
              }
              placeholder={t('stats.modelPricing.defaultsToInput', 'Defaults to input rate')}
              aria-invalid={
                error !== null && parsePricingRateField(form.cacheWriteRate, false) === 'invalid'
              }
            />
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-2xs text-muted-foreground">
            {t(
              'stats.modelPricing.estimateFootnote',
              'Values are USD API-equivalent estimates. Enter 0 for models explicitly billed at $0.'
            )}
          </p>
          <Button type="submit" size="sm" disabled={saving}>
            {editing
              ? t('stats.modelPricing.saveChanges', 'Save changes')
              : t('stats.modelPricing.addPricing', 'Add pricing')}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

function PricingProviderField({
  form,
  onFormChange
}: Pick<ModelPricingEntryFormProps, 'form' | 'onFormChange'>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1.5">
      <Label htmlFor="custom-pricing-provider" variant="dialog-field">
        {t('stats.modelPricing.providerLabel', 'Provider scope')}
      </Label>
      <Select
        value={form.provider}
        onValueChange={(value) => {
          const provider = CUSTOM_MODEL_PRICING_PROVIDERS.find((item) => item === value)
          if (provider) {
            onFormChange((prev) => ({ ...prev, provider }))
          }
        }}
      >
        <SelectTrigger id="custom-pricing-provider" size="sm" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CUSTOM_MODEL_PRICING_PROVIDERS.map((provider) => (
            <SelectItem key={provider} value={provider}>
              {pricingProviderLabel(provider, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
