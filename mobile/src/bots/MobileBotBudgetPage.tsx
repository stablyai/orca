import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  BotDailyBudgetReason,
  BotDailyBudgetStatus
} from '../../../src/shared/bots/bot-daily-budget'
import {
  botBudgetDay,
  formatBotBudgetUsd,
  parseBotBudgetUsd
} from '../../../src/shared/bots/bot-budget-calendar'
import { latestBotBudgetStatus } from '../../../src/shared/bots/bot-budget-status-order'
import { TextField } from '../components/composer-input/TextField'
import { ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SwitchRow } from '../host-screen/workspace-options/workspace-option-rows'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botBudgetRead, botBudgetSet } from './bot-budget-operations'

function MobileBudgetForm(props: {
  status: BotDailyBudgetStatus
  client: RpcClient | null
  disabled: boolean
  onSaved: (status: BotDailyBudgetStatus) => void
}) {
  const t = useMobileTranslation()
  const { status } = props
  const [enabled, setEnabled] = useState(status.policy?.enabled ?? false)
  const [limitUsd, setLimit] = useState(
    status.policy ? formatBotBudgetUsd(status.policy.limitMicrousd) : ''
  )
  const [timezone, setTimezone] = useState(
    () => status.policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (!props.client || busy || props.disabled) {
      return
    }
    setError(null)
    try {
      try {
        parseBotBudgetUsd(limitUsd.trim())
      } catch {
        throw new Error(
          t(
            'bots.budget.invalidLimit',
            'Enter a positive USD amount with up to six decimal places.'
          )
        )
      }
      try {
        botBudgetDay(Date.now(), timezone.trim())
      } catch {
        throw new Error(
          t(
            'bots.budget.invalidTimezone',
            'Enter a valid IANA time zone, such as America/Sao_Paulo.'
          )
        )
      }
      setBusy(true)
      props.onSaved(
        botBudgetSet.interpret(
          await botBudgetSet.request(
            props.client,
            {
              botId: status.botId,
              enabled,
              limitUsd: limitUsd.trim(),
              timezone: timezone.trim(),
              expectedRevision: status.policy?.revision ?? 0
            },
            { failWhenDisconnected: true }
          )
        )
      )
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t('bots.budget.saveFailed', 'Could not save the budget. Refresh and try again.')
      )
    } finally {
      setBusy(false)
    }
  }
  const locked = props.disabled || busy
  return (
    <>
      <SettingsSection
        title={t('bots.budget.policy', 'Daily budget')}
        footer={t(
          'bots.budget.policyDetail',
          'Off by default. Only the owner can change this limit. Pausing the bot or changing chats keeps the day’s usage.'
        )}
      >
        <SwitchRow
          label={t('bots.budget.enable', 'Limit daily usage')}
          value={enabled}
          onChange={setEnabled}
          disabled={locked}
        />
        <TextField
          label={t('bots.budget.limit', 'Daily limit (USD)')}
          value={limitUsd}
          onChangeText={(value) => {
            setLimit(value)
            setError(null)
          }}
          keyboardType="decimal-pad"
          editable={!locked}
        />
        <TextField
          label={t('bots.budget.timezone', 'Reset time zone')}
          value={timezone}
          onChangeText={(value) => {
            setTimezone(value)
            setError(null)
          }}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!locked}
          returnKeyType="done"
          onSubmitEditing={() => void save()}
        />
        <ListRow
          title={t('bots.budget.save', 'Save budget')}
          accent
          onPress={() => void save()}
          busy={busy}
          disabled={locked}
          accessibilityRole="button"
        />
      </SettingsSection>
      {error ? (
        <SettingsNote alert error>
          {error}
        </SettingsNote>
      ) : null}
      <SettingsNote>{t('bots.budget.midnight', 'Resets at local midnight.')}</SettingsNote>
    </>
  )
}

export function MobileBotBudgetPage(props: {
  botId: string
  client: RpcClient | null
  online: boolean
  routeReads: number
  banner: ReactNode
  onBack: { label: string; onPress: () => void }
}) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const [status, setStatus] = useState<BotDailyBudgetStatus | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const reads = useRef(0)
  const { botId, client, routeReads } = props
  const load = useCallback(async () => {
    const read = ++reads.current
    if (!client) {
      setError(true)
      return
    }
    setLoading(true)
    try {
      const next = botBudgetRead.interpret(await botBudgetRead.request(client, { botId }))
      if (read === reads.current) {
        setStatus((current) => latestBotBudgetStatus(current, next))
        setError(false)
      }
    } catch {
      if (read === reads.current) {
        setError(true)
      }
    } finally {
      if (read === reads.current) {
        setLoading(false)
      }
    }
  }, [client, botId])
  useEffect(() => {
    void load()
    return () => {
      reads.current += 1
    }
  }, [load, routeReads])
  const reasons: Record<BotDailyBudgetReason, string> = {
    disabled: t('bots.budget.disabled', 'Off'),
    available: t('bots.budget.available', 'Available'),
    budget_exhausted: t('bots.budget.exhausted', 'Daily budget reached'),
    accounting_unavailable: t('bots.budget.unavailable', 'Usage coverage unavailable')
  }
  const timezone = status?.policy?.timezone
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: timezone
      }),
    [locale, timezone]
  )
  const usdFormat = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 6
      }),
    [locale]
  )
  const date = (at: number) => dateFormat.format(at)
  const usd = (amount: number) => usdFormat.format(amount / 1_000_000)
  return (
    <>
      <SheetHeader title={t('bots.budget.title', 'Daily budget')} onBack={props.onBack} />
      {props.banner}
      {error ? (
        <SettingsNote alert error>
          {t(
            'bots.budget.readFailed',
            'Could not read the budget. Check the connection and update the host, then refresh.'
          )}
        </SettingsNote>
      ) : !status ? (
        <SettingsNote>{t('bots.budget.loading', 'Reading budget…')}</SettingsNote>
      ) : null}
      <SettingsSection first>
        <ListRow
          title={t('bots.budget.refresh', 'Refresh')}
          onPress={() => void load()}
          busy={loading}
          disabled={!props.online}
          accessibilityRole="button"
        />
      </SettingsSection>
      {status ? (
        <>
          <SettingsSection
            title={t('bots.budget.status', 'Current day')}
            footer={t(
              'bots.budget.basis',
              'Estimated API-equivalent USD. When enabled, new work stops when observed usage reaches the limit. Work already running may finish and exceed it; this is not a billing cap.'
            )}
          >
            <ListRow title={t('bots.budget.state', 'Status')} subtitle={reasons[status.reason]} />
            <ListRow
              title={t('bots.budget.used', 'Observed cost')}
              subtitle={
                status.dayStartsAt === null
                  ? t('bots.budget.notConfigured', 'Set a time zone to read daily usage.')
                  : usd(status.usedMicrousd)
              }
            />
            {status.policy ? (
              <ListRow
                title={t('bots.budget.limit', 'Daily limit (USD)')}
                subtitle={usd(status.policy.limitMicrousd)}
              />
            ) : null}
            {status.resetsAt !== null ? (
              <ListRow
                title={t('bots.budget.reset', 'Next reset')}
                subtitle={`${date(status.resetsAt)} · ${status.policy?.timezone}`}
                subtitleLines={3}
              />
            ) : null}
            <ListRow
              title={t('bots.budget.sources', 'Usage sources')}
              subtitle={t(
                'bots.budget.sourcesDetail',
                'Claude SDK pipeline totals and verified Codex token deltas. Provider-side charges outside these sources may be absent.'
              )}
              subtitleLines={5}
            />
            <ListRow
              title={t('bots.budget.observedAt', 'Last checked')}
              subtitle={date(status.observedAt)}
            />
            <ListRow
              title={t('bots.budget.coverage', 'Coverage started')}
              subtitle={date(status.coverageStartedAt)}
            />
            {status.unpricedEvents > 0 || status.incompleteTurns > 0 ? (
              <ListRow
                title={t('bots.budget.gaps', 'Unverified usage')}
                subtitle={t(
                  'bots.budget.gapCounts',
                  'Unpriced events: {{events}} · Coverage gaps: {{turns}}',
                  { events: status.unpricedEvents, turns: status.incompleteTurns }
                )}
              />
            ) : null}
          </SettingsSection>
          {status.reason === 'accounting_unavailable' ? (
            <SettingsNote alert>
              {t(
                'bots.budget.coverageDetail',
                'A complete local day of usage is required. Missing or unpriced usage also blocks new work. Refresh to check coverage.'
              )}
            </SettingsNote>
          ) : null}
          <MobileBudgetForm
            key={`${botId}:${status.policy?.revision ?? 0}`}
            status={status}
            client={client}
            disabled={!props.online || !client}
            onSaved={(next) => {
              reads.current += 1
              setStatus((current) => latestBotBudgetStatus(current, next))
              setError(false)
              setLoading(false)
            }}
          />
        </>
      ) : null}
    </>
  )
}
