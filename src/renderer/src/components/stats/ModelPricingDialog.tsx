import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import {
  customModelPricingEntryKey,
  isExplicitZeroPricing,
  matchCustomModelPricing,
  normalizeCustomModelPricingEntries,
  normalizePricingEndpoint,
  removeCustomModelPricingEntry,
  upsertCustomModelPricingEntry,
  type CustomModelPricingEntry,
  type UsageAnalyticsProvider
} from '#shared/agent-usage/pricing/custom-model-pricing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { ModelPricingEntryForm } from './ModelPricingEntryForm'
import {
  EMPTY_MODEL_PRICING_FORM,
  draftFromObservedModel,
  formatPricingRateUsd,
  parsePricingRateField,
  pricingFormFromEntry,
  pricingProviderLabel,
  type ModelPricingDraftRequest,
  type ModelPricingFormState
} from './model-pricing-form'

export type { ModelPricingDraftRequest } from './model-pricing-form'

type ModelPricingDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialDraft?: ModelPricingDraftRequest | null
}

export function ModelPricingDialog({
  open,
  onOpenChange,
  initialDraft
}: ModelPricingDialogProps): React.JSX.Element {
  const t = useTranslate()
  const rawEntries = useAppStoreKey('settings', (settings) => settings?.customModelPricing)
  const claudeModels = useAppStoreKey('claudeUsageModelBreakdown')
  const codexModels = useAppStoreKey('codexUsageModelBreakdown')
  const openCodeModels = useAppStoreKey('openCodeUsageModelBreakdown')
  const museModels = useAppStoreKey('museUsageModelBreakdown')
  const updateSettings = appStoreActions.updateSettings

  const entries = useMemo(() => normalizeCustomModelPricingEntries(rawEntries), [rawEntries])
  const [form, setForm] = useState<ModelPricingFormState>(EMPTY_MODEL_PRICING_FORM)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const modelInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    setError(null)
    if (initialDraft) {
      const existing =
        initialDraft.provider !== 'all'
          ? matchCustomModelPricing(
              entries,
              initialDraft.provider,
              initialDraft.endpoint
                ? `${initialDraft.endpoint}/${initialDraft.modelId}`
                : initialDraft.modelId
            )
          : null
      if (existing) {
        setEditingKey(customModelPricingEntryKey(existing))
        setForm(pricingFormFromEntry(existing))
      } else {
        setEditingKey(null)
        setForm({
          ...EMPTY_MODEL_PRICING_FORM,
          modelId: initialDraft.modelId,
          provider: initialDraft.provider,
          endpoint: initialDraft.endpoint ?? ''
        })
      }
    } else {
      setEditingKey(null)
      setForm(EMPTY_MODEL_PRICING_FORM)
    }
  }, [open, initialDraft, entries])

  const observedUnpriced = useMemo(() => {
    const seen = new Set<string>()
    const items: { key: string; modelId: string; provider: UsageAnalyticsProvider }[] = []
    const collect = (
      provider: UsageAnalyticsProvider,
      rows: readonly { key: string; estimatedCostUsd?: number | null }[]
    ): void => {
      for (const row of rows) {
        if (!row.key || row.key === 'unknown') {
          continue
        }
        const alreadyCustom = matchCustomModelPricing(entries, provider, row.key) !== null
        const hasBuiltin = row.estimatedCostUsd !== null && row.estimatedCostUsd !== undefined
        if (alreadyCustom || hasBuiltin) {
          continue
        }
        const dedupeKey = `${provider}:${row.key.toLowerCase()}`
        if (seen.has(dedupeKey)) {
          continue
        }
        seen.add(dedupeKey)
        items.push({ key: dedupeKey, modelId: row.key, provider })
      }
    }
    collect('claude', claudeModels)
    collect('codex', codexModels)
    collect('opencode', openCodeModels)
    collect('muse', museModels)
    return items
  }, [claudeModels, codexModels, entries, museModels, openCodeModels])

  const resetForm = (): void => {
    setEditingKey(null)
    setForm(EMPTY_MODEL_PRICING_FORM)
    setError(null)
  }

  const handleSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const modelId = form.modelId.trim()
    if (!modelId) {
      setError(
        t(
          'stats.modelPricing.errorModelRequired',
          'Enter the exact model identifier shown in usage records.'
        )
      )
      modelInputRef.current?.focus()
      return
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
      setError(
        t(
          'stats.modelPricing.errorInvalidRate',
          'Rates must be non-negative USD numbers per 1 million tokens (enter 0 for an explicitly free model).'
        )
      )
      return
    }

    const endpoint = normalizePricingEndpoint(form.endpoint)
    const nextEntry: CustomModelPricingEntry = {
      modelId,
      provider: form.provider,
      ...(endpoint ? { endpoint } : {}),
      inputPerMillionUsd: inputRate,
      outputPerMillionUsd: outputRate,
      ...(cacheReadRate !== undefined ? { cacheReadPerMillionUsd: cacheReadRate } : {}),
      ...(cacheWriteRate !== undefined ? { cacheWritePerMillionUsd: cacheWriteRate } : {})
    }
    const nextEntries = upsertCustomModelPricingEntry(entries, nextEntry, editingKey)
    setSaving(true)
    setError(null)
    try {
      await updateSettings({ customModelPricing: nextEntries })
      resetForm()
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async (entry: CustomModelPricingEntry): Promise<void> => {
    const key = customModelPricingEntryKey(entry)
    const nextEntries = removeCustomModelPricingEntry(entries, key)
    setSaving(true)
    try {
      await updateSettings({ customModelPricing: nextEntries })
      if (editingKey === key) {
        resetForm()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" scrollable>
        <DialogHeader>
          <DialogTitle>{t('stats.modelPricing.dialogTitle', 'Custom model pricing')}</DialogTitle>
          <DialogDescription>
            {t(
              'stats.modelPricing.dialogDescription',
              'Set estimated USD rates per 1 million tokens for unrecognized models or custom endpoints. Configured rates recalculate Stats & Usage summaries, including already-recorded usage.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {observedUnpriced.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border/60 bg-card/40 p-3">
              <p className="text-xs font-medium text-foreground">
                {t('stats.modelPricing.unpricedObservedTitle', 'Observed unpriced models')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {observedUnpriced.map((item) => (
                  <Button
                    key={item.key}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="h-auto gap-1.5 py-1 font-mono text-2xs"
                    onClick={() => {
                      const draft = draftFromObservedModel(item.modelId, item.provider)
                      setEditingKey(null)
                      setError(null)
                      setForm({
                        ...EMPTY_MODEL_PRICING_FORM,
                        modelId: draft.modelId,
                        provider: draft.provider,
                        endpoint: draft.endpoint ?? ''
                      })
                      modelInputRef.current?.focus()
                    }}
                  >
                    <Plus className="size-3 shrink-0" />
                    <span className="truncate">{item.modelId}</span>
                    <span className="font-sans text-muted-foreground">
                      ({pricingProviderLabel(item.provider, t)})
                    </span>
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          <ModelPricingEntryForm
            form={form}
            editing={editingKey !== null}
            saving={saving}
            error={error}
            modelInputRef={modelInputRef}
            onFormChange={setForm}
            onCancelEdit={resetForm}
            onSubmit={(event) => void handleSave(event)}
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('stats.modelPricing.configuredHeading', 'Configured overrides')}
              </h4>
              <span className="text-2xs text-muted-foreground">
                {t(
                  'stats.modelPricing.removeRestoresHint',
                  'Removing an override restores built-in pricing when available.'
                )}
              </span>
            </div>

            {entries.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/60 bg-card/30 px-4 py-5 text-xs text-muted-foreground">
                {t(
                  'stats.modelPricing.emptyList',
                  'No custom model pricing configured yet. Built-in rates are used where available.'
                )}
              </div>
            ) : (
              <div className="divide-y divide-border/60 rounded-lg border border-border/60 bg-card/40">
                {entries.map((entry) => {
                  const key = customModelPricingEntryKey(entry)
                  const zeroRate = isExplicitZeroPricing(entry)
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-medium text-foreground break-all">
                            {entry.endpoint ? `${entry.endpoint}/${entry.modelId}` : entry.modelId}
                          </span>
                          <Badge variant="outline" className="text-3xs">
                            {pricingProviderLabel(entry.provider, t)}
                          </Badge>
                          {zeroRate ? (
                            <Badge variant="secondary" className="text-3xs">
                              {t('stats.modelPricing.explicitZeroBadge', '$0 rate')}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-2xs text-muted-foreground">
                          {t(
                            'stats.modelPricing.rateSummary',
                            'In {{input}} · Out {{output}} USD / 1M tokens',
                            {
                              input: formatPricingRateUsd(entry.inputPerMillionUsd),
                              output: formatPricingRateUsd(entry.outputPerMillionUsd)
                            }
                          )}
                          {entry.cacheReadPerMillionUsd !== undefined
                            ? ` · ${t('stats.modelPricing.cacheReadShort', 'Cache read {{rate}}', {
                                rate: formatPricingRateUsd(entry.cacheReadPerMillionUsd)
                              })}`
                            : ''}
                          {entry.cacheWritePerMillionUsd !== undefined
                            ? ` · ${t(
                                'stats.modelPricing.cacheWriteShort',
                                'Cache write {{rate}}',
                                {
                                  rate: formatPricingRateUsd(entry.cacheWritePerMillionUsd)
                                }
                              )}`
                            : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={saving}
                          aria-label={t(
                            'stats.modelPricing.editAria',
                            'Edit pricing for {{model}}',
                            {
                              model: entry.modelId
                            }
                          )}
                          onClick={() => {
                            setEditingKey(key)
                            setForm(pricingFormFromEntry(entry))
                            setError(null)
                            modelInputRef.current?.focus()
                          }}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={saving}
                          aria-label={t(
                            'stats.modelPricing.removeAria',
                            'Remove pricing override for {{model}}',
                            { model: entry.modelId }
                          )}
                          onClick={() => void handleRemove(entry)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('stats.modelPricing.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
