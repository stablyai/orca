import { useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { toast } from 'sonner'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import {
  accountCapacity,
  CAPACITY_WINDOWS,
  type AccountBudget,
  type AccountWindowBudget,
  type CapacityWindow
} from '../../../../../shared/agent-accounts/account-capacity'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../../../../shared/errors/error-message'

export type CapacityDashboardRow = {
  id: string
  name: string
  provider: 'claude' | 'codex'
  reading: ProviderRateLimits | null
  budget?: AccountBudget
}

const emptyWindow = (): AccountWindowBudget => ({
  minimumPercent: 0,
  otherUsePerDayPercent: 0,
  inFlightPercent: 0
})

function ReserveEditor({
  row,
  save,
  now
}: {
  row: CapacityDashboardRow
  save: (budget: AccountBudget) => Promise<void>
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<AccountBudget>({ windows: {} })
  const [saving, setSaving] = useState(false)
  const names: Record<CapacityWindow, string> = {
    session: t('accounts.capacity.session', 'Session'),
    weekly: t('accounts.capacity.weekly', 'Weekly'),
    monthly: t('accounts.capacity.monthly', 'Monthly'),
    fableWeekly: t('accounts.capacity.modelWeekly', 'Model weekly')
  }
  const fields = [
    ['minimumPercent', t('accounts.capacity.minimum', 'Always keep (%)')],
    ['otherUsePerDayPercent', t('accounts.capacity.daily', 'Other use per day (%)')],
    ['inFlightPercent', t('accounts.capacity.margin', 'In-flight margin (%)')]
  ] as const
  const update = (name: CapacityWindow, patch: Partial<AccountWindowBudget>) =>
    setDraft((current) => ({
      windows: {
        ...current.windows,
        [name]: { ...emptyWindow(), ...current.windows[name], ...patch }
      }
    }))
  const submit = async () => {
    setSaving(true)
    await save(draft)
      .then(() => setOpen(false))
      .catch((error) => {
        toast.error(t('accounts.capacity.saveFailed', 'Could not save reserve'), {
          description: errorMessage(error)
        })
      })
      .finally(() => setSaving(false))
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (saving) {
          return
        }
        if (next) {
          setDraft(row.budget ?? { windows: {} })
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs">
          {t('accounts.capacity.edit', 'Edit reserve')}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80" align="end">
        <div className="max-h-[var(--radix-popover-content-available-height)] scrollbar-sleek space-y-4 overflow-y-auto p-3">
          <div className="space-y-1">
            <p className="text-sm font-medium">{row.name}</p>
            <p className="text-xs text-muted-foreground">
              {t(
                'accounts.capacity.explanation',
                'Each percentage uses that window’s allowance. Other use is reserved for the time left until reset.'
              )}
            </p>
          </div>
          {CAPACITY_WINDOWS.filter(
            (name) =>
              name === 'session' || name === 'weekly' || row.reading?.[name] || draft.windows[name]
          ).map((name) => {
            const policy = draft.windows[name] ?? emptyWindow()
            return (
              <fieldset key={name} className="space-y-2" disabled={saving}>
                <legend className="mb-2 text-xs font-medium">{names[name]}</legend>
                {fields.map(([field, label]) => (
                  <Label key={field} variant="settings" className="justify-between">
                    {label}
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      className="h-7 w-20"
                      value={policy[field]}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber
                        if (Number.isFinite(value) && value >= 0 && value <= 100) {
                          update(name, { [field]: value })
                        }
                      }}
                    />
                  </Label>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      update(name, {
                        temporary: { percent: 20, until: Date.now() + 86_400_000 }
                      })
                    }
                  >
                    {t('accounts.capacity.moreToday', '+20% for 24 hours')}
                  </Button>
                  {policy.temporary && policy.temporary.until > now ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => update(name, { temporary: undefined })}
                    >
                      {t('accounts.capacity.clearTemporary', 'Clear temporary reserve')}
                    </Button>
                  ) : null}
                </div>
              </fieldset>
            )
          })}
          <div className="flex justify-between gap-2">
            <Button
              variant="ghost"
              size="xs"
              disabled={saving}
              onClick={() => setDraft({ windows: {} })}
            >
              {t('accounts.capacity.noReserve', 'No reserve')}
            </Button>
            <Button size="xs" disabled={saving} onClick={() => void submit()}>
              {t('accounts.capacity.save', 'Save reserve')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function AccountCapacityDashboard({
  rows,
  save,
  routingEnabled = false,
  setRouting,
  now: fixedNow
}: {
  rows: CapacityDashboardRow[]
  save: (row: CapacityDashboardRow, budget: AccountBudget) => Promise<void>
  routingEnabled?: boolean
  setRouting?: (enabled: boolean) => Promise<void>
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const clock = useNow(30_000, fixedNow === undefined)
  const now = fixedNow ?? clock
  const labels = {
    available: t('accounts.capacity.available', 'Available'),
    reserved: t('accounts.capacity.reserved', 'Reserved for you'),
    exhausted: t('accounts.capacity.exhausted', 'Provider limit reached'),
    unknown: t('accounts.capacity.unknown', 'Refresh usage to verify capacity')
  }
  return (
    <section className="space-y-3" aria-label={t('accounts.capacity.title', 'Account capacity')}>
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t('accounts.capacity.title', 'Account capacity')}</h3>
        <p className="text-xs text-muted-foreground">
          {t(
            'accounts.capacity.description',
            'Keep capacity for other work until reset. Use the account order below to put coding accounts first.'
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            'accounts.capacity.enforcementScope',
            'Routing checks verified capacity before chat launches and new turns. Running turns can still consume capacity. Terminal launches are blocked for configured providers while routing is on.'
          )}
        </p>
      </div>
      {setRouting && (
        <Label variant="settings" className="flex items-center justify-between">
          {t('accounts.capacity.routing', 'Route chats by available capacity')}
          <Switch
            checked={routingEnabled}
            onCheckedChange={(enabled) => {
              void setRouting(enabled).catch((error) =>
                toast.error(t('accounts.capacity.saveFailed', 'Could not save reserve'), {
                  description: errorMessage(error)
                })
              )
            }}
          />
        </Label>
      )}
      {rows.map((row) => {
        const capacity = accountCapacity(row.reading, row.budget, now)
        const limit = capacity.windows.find((window) => window.window === capacity.limitingWindow)
        const percent = (value: number) => `${Math.floor(value)}%`
        return (
          <div
            key={`${row.provider}:${row.id}`}
            className="space-y-2 rounded-md border border-border p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{row.name}</p>
                <p className="text-xs text-muted-foreground">
                  {row.provider === 'claude'
                    ? t('accounts.capacity.claude', 'Claude')
                    : t('accounts.capacity.codex', 'Codex')}{' '}
                  · {labels[capacity.status]}
                </p>
              </div>
              <ReserveEditor now={now} row={row} save={(budget) => save(row, budget)} />
            </div>
            {limit && capacity.status !== 'unknown' ? (
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <p className="text-muted-foreground">
                    {t('accounts.capacity.remaining', 'Remaining')}
                  </p>
                  <p className="tabular-nums">{percent(limit.remainingPercent)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">
                    {t('accounts.capacity.protected', 'Reserved + margin')}
                  </p>
                  <p className="tabular-nums">
                    {percent(limit.reservedPercent + limit.inFlightPercent)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">
                    {t('accounts.capacity.orca', 'Available to Orca')}
                  </p>
                  <p className="tabular-nums">{percent(limit.availablePercent)}</p>
                </div>
              </div>
            ) : null}
            {limit?.resetsAt ? (
              <p className="text-xs text-muted-foreground">
                {t('accounts.capacity.resets', 'Limiting window resets: {{time}}', {
                  time: new Date(limit.resetsAt).toLocaleString(locale)
                })}
              </p>
            ) : null}
            {row.reading ? (
              <p className="text-xs text-muted-foreground">
                {t('accounts.capacity.checked', 'Usage checked: {{time}}', {
                  time: new Date(row.reading.updatedAt).toLocaleTimeString(locale)
                })}
              </p>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
