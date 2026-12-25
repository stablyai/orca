import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat, uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotDailyBudgetReason,
  BotDailyBudgetStatus
} from '../../../../../shared/bots/bot-daily-budget'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'
import { formatBotBudgetUsd } from '../../../../../shared/bots/bot-budget-calendar'
import { latestBotBudgetStatus } from '../../../../../shared/bots/bot-budget-status-order'
import {
  readBotBudgetSettings,
  saveBotBudgetDraft,
  validateBotBudgetDraft,
  type BotBudgetPolicyDraft
} from './bot-budget-settings-requests'

const USD_FORMAT: Intl.NumberFormatOptions = {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6
}

function useBotBudget(bot: Bot) {
  const { id: botId, hostId } = bot
  const [status, setStatus] = useState<BotDailyBudgetStatus | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const reads = useRef(0)
  const load = useCallback(async () => {
    const read = ++reads.current
    setLoading(true)
    const result = await readBotBudgetSettings({ hostId, id: botId })
    if (read === reads.current) {
      if (result.ok) {
        setStatus((current) => latestBotBudgetStatus(current, result.status))
      }
      setError(!result.ok)
      setLoading(false)
    }
  }, [botId, hostId])
  useEffect(() => {
    setStatus(null)
    void load()
    const stop = onBotsChanged(() => void load(), hostId, { botId, kinds: ['settings', 'status'] })
    return () => {
      stop()
      reads.current += 1
    }
  }, [botId, hostId, load])
  const save = async (policy: BotBudgetPolicyDraft) => {
    const next = await callBotRpc<BotDailyBudgetStatus>({ hostId }, 'bots.budget.set', {
      botId,
      ...policy
    })
    reads.current += 1
    setLoading(false)
    setStatus((current) => latestBotBudgetStatus(current, next))
    setError(false)
  }
  return { status, error, loading, load, save }
}

export function BotBudgetStatus({ status }: { status: BotDailyBudgetStatus }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const usd = (amount: number) => uiNumberFormat(USD_FORMAT, locale).format(amount / 1_000_000)
  const reasons: Record<BotDailyBudgetReason, string> = {
    disabled: t('bots.budget.disabled', 'Off'),
    available: t('bots.budget.available', 'Available'),
    budget_exhausted: t('bots.budget.exhausted', 'Daily budget reached'),
    accounting_unavailable: t('bots.budget.unavailable', 'Usage coverage unavailable')
  }
  const timezone = status.policy?.timezone
  const dateFormat = useMemo(
    () => uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }, locale),
    [locale, timezone]
  )
  const date = (at: number) => dateFormat.format(at)
  return (
    <SettingsInsetGroup
      title={t('bots.budget.status', 'Current day')}
      foot={t(
        'bots.budget.basis',
        'Estimated API-equivalent USD. When enabled, new work stops when observed usage reaches the limit. Work already running may finish and exceed it; this is not a billing cap.'
      )}
    >
      <SettingsInsetRow
        title={t('bots.budget.state', 'Status')}
        detail={reasons[status.reason]}
        wrapDetail
      />
      <SettingsInsetRow
        title={t('bots.budget.used', 'Observed cost')}
        detail={
          status.dayStartsAt === null
            ? t('bots.budget.notConfigured', 'Set a time zone to read daily usage.')
            : usd(status.usedMicrousd)
        }
        wrapDetail
      />
      {status.policy ? (
        <SettingsInsetRow
          title={t('bots.budget.limit', 'Daily limit (USD)')}
          detail={usd(status.policy.limitMicrousd)}
          wrapDetail
        />
      ) : null}
      {status.resetsAt !== null ? (
        <SettingsInsetRow
          title={t('bots.budget.reset', 'Next reset')}
          detail={`${date(status.resetsAt)} · ${status.policy?.timezone}`}
          wrapDetail
        />
      ) : null}
      <SettingsInsetRow
        title={t('bots.budget.sources', 'Usage sources')}
        detail={t(
          'bots.budget.sourcesDetail',
          'Claude SDK pipeline totals and verified Codex token deltas. Provider-side charges outside these sources may be absent.'
        )}
        wrapDetail
      />
      <SettingsInsetRow
        title={t('bots.budget.observedAt', 'Last checked')}
        detail={date(status.observedAt)}
        wrapDetail
      />
      <SettingsInsetRow
        title={t('bots.budget.coverage', 'Coverage started')}
        detail={date(status.coverageStartedAt)}
        wrapDetail
      />
      {status.unpricedEvents > 0 || status.incompleteTurns > 0 ? (
        <SettingsInsetRow
          title={t('bots.budget.gaps', 'Unverified usage')}
          detail={t(
            'bots.budget.gapCounts',
            'Unpriced events: {{events}} · Coverage gaps: {{turns}}',
            { events: status.unpricedEvents, turns: status.incompleteTurns }
          )}
          wrapDetail
        />
      ) : null}
      {status.reason === 'accounting_unavailable' ? (
        <SettingsInsetRow
          title={t('bots.budget.workBlocked', 'New work is blocked')}
          detail={t(
            'bots.budget.coverageDetail',
            'A complete local day of usage is required. Missing or unpriced usage also blocks new work. Refresh to check coverage.'
          )}
          wrapDetail
        />
      ) : null}
    </SettingsInsetGroup>
  )
}

export function BotBudgetPolicyForm({
  status,
  save
}: {
  status: BotDailyBudgetStatus
  save: ReturnType<typeof useBotBudget>['save']
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [enabled, setEnabled] = useState(status.policy?.enabled ?? false)
  const [limitUsd, setLimit] = useState(
    status.policy ? formatBotBudgetUsd(status.policy.limitMicrousd) : ''
  )
  const [timezone, setTimezone] = useState(
    () => status.policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState<'limit' | 'timezone' | null>(null)
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    const problem = validateBotBudgetDraft(limitUsd, timezone)
    setInvalid(problem)
    if (problem !== null) {
      setError(
        problem === 'limit'
          ? t(
              'bots.budget.invalidLimit',
              'Enter a positive USD amount with up to six decimal places.'
            )
          : t(
              'bots.budget.invalidTimezone',
              'Enter a valid IANA time zone, such as America/Sao_Paulo.'
            )
      )
      return
    }
    setSaving(true)
    const result = await saveBotBudgetDraft(save, {
      enabled,
      limitUsd: limitUsd.trim(),
      timezone: timezone.trim(),
      expectedRevision: status.policy?.revision ?? 0
    })
    if (!result.ok) {
      setError(
        result.error instanceof Error
          ? result.error.message
          : t('bots.budget.saveFailed', 'Could not save the budget. Refresh and try again.')
      )
    }
    setSaving(false)
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-col gap-3">
      <SettingsInsetGroup
        title={t('bots.budget.policy', 'Daily budget')}
        foot={t(
          'bots.budget.policyDetail',
          'Off by default. Only the owner can change this limit. Pausing the bot or changing chats keeps the day’s usage.'
        )}
      >
        <SettingsInsetRow
          title={t('bots.budget.enable', 'Limit daily usage')}
          end={
            <Switch
              size="compact"
              aria-label={t('bots.budget.enable', 'Limit daily usage')}
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={saving}
            />
          }
        />
        <SettingsInsetRow
          title={
            <label htmlFor={`${id}-limit`}>{t('bots.budget.limit', 'Daily limit (USD)')}</label>
          }
          wrapEnd="select"
          className="@max-[440px]/settings-view:[&>fieldset]:pl-0"
          end={
            <Input
              id={`${id}-limit`}
              inputMode="decimal"
              value={limitUsd}
              onChange={(event) => {
                setLimit(event.target.value)
                if (invalid === 'limit') {
                  setInvalid(null)
                  setError(null)
                }
              }}
              disabled={saving}
              aria-invalid={invalid === 'limit'}
              aria-describedby={error ? `${id}-error` : undefined}
              className="w-40 max-w-full"
            />
          }
        />
        <SettingsInsetRow
          title={
            <label htmlFor={`${id}-timezone`}>{t('bots.budget.timezone', 'Reset time zone')}</label>
          }
          detail={t('bots.budget.midnight', 'Resets at local midnight.')}
          wrapEnd="select"
          className="@max-[440px]/settings-view:[&>fieldset]:pl-0"
          end={
            <Input
              id={`${id}-timezone`}
              value={timezone}
              onChange={(event) => {
                setTimezone(event.target.value)
                if (invalid === 'timezone') {
                  setInvalid(null)
                  setError(null)
                }
              }}
              disabled={saving}
              aria-invalid={invalid === 'timezone'}
              aria-describedby={error ? `${id}-error` : undefined}
              className="w-56 max-w-full"
            />
          }
        />
      </SettingsInsetGroup>
      {error ? (
        <p id={`${id}-error`} role="alert" className="px-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="sm" disabled={saving} aria-busy={saving} className="self-start">
        {t('bots.budget.save', 'Save budget')}
      </Button>
    </form>
  )
}

export function BotBudgetPage({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const budget = useBotBudget(bot)
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-3 px-1">
        <p role="status" className="text-xs text-muted-foreground">
          {budget.error
            ? t(
                'bots.budget.readFailed',
                'Could not read the budget. Check the connection and update the host, then refresh.'
              )
            : !budget.status
              ? t('bots.budget.loading', 'Reading budget…')
              : t('bots.budget.refreshDetail', 'Refresh to read the latest observed usage.')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={budget.loading}
          onClick={() => void budget.load()}
        >
          {t('bots.budget.refresh', 'Refresh')}
        </Button>
      </div>
      {budget.status ? (
        <>
          <BotBudgetStatus status={budget.status} />
          <BotBudgetPolicyForm
            key={`${bot.hostId}:${bot.id}:${budget.status.policy?.revision ?? 0}`}
            status={budget.status}
            save={budget.save}
          />
        </>
      ) : null}
    </>
  )
}
