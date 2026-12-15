import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatApiSpendChipTitle } from '../usage/usage-chip-title'
import { UsageBar } from '../usage/usage-meter'

type Reference = { base: number; multiplier: number }

function dailyTokens({ base, multiplier }: Reference): number | null {
  const target = Math.round(base * multiplier)
  return Number.isSafeInteger(base) &&
    base > 0 &&
    Number.isFinite(multiplier) &&
    multiplier >= 0.01 &&
    Number.isSafeInteger(target) &&
    target > 0
    ? target
    : null
}

function loadReference(key: string): Reference | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      stored &&
      typeof stored === 'object' &&
      'base' in stored &&
      typeof stored.base === 'number' &&
      'multiplier' in stored &&
      typeof stored.multiplier === 'number'
    ) {
      const ref = { base: stored.base, multiplier: stored.multiplier }
      return dailyTokens(ref) ? ref : null
    }
  } catch {
    return null
  }
  return null
}

export function ApiTokenReading({
  p,
  spend,
  inMenu
}: {
  p: ProviderRateLimits
  spend: ProviderApiSpend
  inMenu: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const provider = getProviderDisplayName(p.provider)
  const key = `orca:api-token-reference:${p.provider}`
  const [reference, setReference] = useState(() => loadReference(key))
  const [open, setOpen] = useState(false)
  const target = reference && dailyTokens(reference)
  const ratio = target ? spend.tokens / target : 0
  const action = (
    <Button type="button" size="xs" variant="muted-field-icon">
      {target
        ? t('accounts.apiSpend.edit', 'Edit reference')
        : t('accounts.apiSpend.set', 'Set reference')}
    </Button>
  )
  function save(value: Reference | null): void {
    try {
      if (value) {
        localStorage.setItem(key, JSON.stringify(value))
      } else {
        localStorage.removeItem(key)
      }
    } catch {
      // When storage is blocked the preview still works while the card is open.
    }
    setReference(value)
    setOpen(false)
  }
  return (
    <div className="space-y-1.5">
      <div
        className="flex items-baseline justify-between gap-2"
        title={formatApiSpendChipTitle(p, spend, t, locale)}
      >
        <span>{t('accounts.apiSpend.tokensToday', 'Tokens today')}</span>
        <span className="font-medium tabular-nums">{spend.tokens.toLocaleString(locale)}</span>
      </div>
      {target && reference ? (
        <>
          <div className="flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-muted-foreground">
              {t('accounts.apiSpend.reference', '{{multiplier}}× reference · {{target}} tokens', {
                multiplier: reference.multiplier.toLocaleString(locale),
                target: target.toLocaleString(locale)
              })}
            </span>
            <span className="font-semibold">
              {ratio.toLocaleString(locale, {
                style: 'percent',
                maximumFractionDigits: 1
              })}
            </span>
          </div>
          <UsageBar
            usedPercent={ratio * 100}
            display="used"
            tone="health"
            className="h-1.5"
            trackClassName="bg-foreground/10"
          />
        </>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs text-muted-foreground">
          {t('accounts.apiSpend.scope', 'All {{provider}} accounts on this host', { provider })}
        </span>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            {inMenu ? (
              <DropdownMenuItem asChild onSelect={(event) => event.preventDefault()}>
                {action}
              </DropdownMenuItem>
            ) : (
              action
            )}
          </DialogTrigger>
          {open ? <ReferenceEditor provider={provider} value={reference} onSave={save} /> : null}
        </Dialog>
      </div>
    </div>
  )
}

function ReferenceEditor({
  provider,
  value,
  onSave
}: {
  provider: string
  value: Reference | null
  onSave: (value: Reference | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [base, setBase] = useState(value?.base.toString() ?? '')
  const [multiple, setMultiple] = useState(value?.multiplier.toString() ?? '1')
  const next = { base: Number(base), multiplier: Number(multiple) }
  const target = dailyTokens(next)
  return (
    <DialogContent className="z-[80] sm:max-w-md" overlayClassName="z-[80]">
      <DialogHeader>
        <DialogTitle>
          {t('accounts.apiSpend.title', 'Daily {{provider}} reference', { provider })}
        </DialogTitle>
        <DialogDescription>
          {t(
            'accounts.apiSpend.help',
            'Enter a daily token count at 1×. To compare with a subscription, enter your own daily estimate and choose a multiplier. This guide never limits requests.'
          )}
        </DialogDescription>
      </DialogHeader>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (target) {
            onSave(next)
          }
        }}
      >
        <div className="grid grid-cols-3 gap-3">
          <Label className="col-span-2 grid" variant="dialog-field">
            {t('accounts.apiSpend.base', 'Tokens at 1×')}
            <Input
              type="number"
              required
              min={1}
              step={1}
              value={base}
              onChange={(event) => setBase(event.target.value)}
            />
          </Label>
          <Label className="grid" variant="dialog-field">
            {t('accounts.apiSpend.multiplier', 'Multiplier')}
            <Input
              type="number"
              required
              min={0.01}
              step={0.01}
              value={multiple}
              onChange={(event) => setMultiple(event.target.value)}
            />
          </Label>
        </div>
        <div className="text-sm tabular-nums" aria-live="polite">
          {t('accounts.apiSpend.preview', 'Daily reference · {{tokens}} tokens', {
            tokens: target?.toLocaleString(locale) ?? '—'
          })}
        </div>
        <DialogFooter>
          {value ? (
            <Button type="button" variant="ghost" onClick={() => onSave(null)}>
              {t('accounts.apiSpend.remove', 'Remove reference')}
            </Button>
          ) : null}
          <Button type="submit" disabled={!target}>
            {t('accounts.apiSpend.save', 'Save reference')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
