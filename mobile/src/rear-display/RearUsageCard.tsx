import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react-native'
import { formatResetDuration } from '../../../src/shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '../../../src/shared/agent-usage/rate-limits/rate-limit-window-label'
import { useMobileAccountsSnapshot } from '../accounts/use-mobile-accounts-snapshot'
import { OpenAIIcon } from '../components/icons/AgentIcons'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { paletteForScheme, radii, spacing, type } from '../theme/mobile-theme'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { PinButton, RearPanel } from './RearPanel'
import { cachedGroups, readingTime, type RearSource } from './rear-cache'
import { currentSource } from './rear-storage'
import { useRearReadings } from './use-rear-readings'
import {
  rearUsage,
  antigravityRows,
  type RearMeter,
  type RearUsageGroup,
  type UsageProvider
} from './rear-usage'

const colors = paletteForScheme('light')
const names = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
const inks = {
  claude: colors.agentQuestion,
  codex: colors.accentBlue,
  antigravity: colors.statusPurple
}

function windowName(minutes: number, t: Translate) {
  if (minutes === 10080) {
    return t('rear.week', 'Weekly')
  }
  if (minutes === 300) {
    return t('accounts.screen.sessionWindow', '5h')
  }
  return minutes > 0 ? formatWindowLabel(minutes) : t('rear.left', 'Left')
}

function resetTime(reset: number | null, now: number, t: Translate) {
  if (reset === null) {
    return null
  }
  if (reset <= now) {
    return t('rear.updating', 'Updating')
  }
  if (reset - now < 60000) {
    return t('rear.soon', 'Resets soon')
  }
  const duration = formatResetDuration(reset - now, (value, unit) => {
    const suffix =
      unit === 'day'
        ? t('rear.day', 'd')
        : unit === 'hour'
          ? t('rear.hour', 'h')
          : t('rear.minute', 'm')
    return String(value) + suffix
  })
  return t('rear.reset', 'Resets in {{time}}', { time: duration })
}

function remaining(meter: RearMeter | undefined, now: number) {
  return meter && (meter.resetsAt === null || meter.resetsAt > now) ? meter.remaining : null
}

function Track({ value, provider }: { value: number | null; provider: UsageProvider }) {
  return (
    <View style={styles.track}>
      {value !== null && value > 0 && (
        <View style={[styles.fill, { width: `${value}%`, backgroundColor: inks[provider] }]} />
      )}
    </View>
  )
}

function Meter({
  meter,
  provider,
  now,
  includePeriod
}: {
  meter: RearMeter
  provider: UsageProvider
  now: number
  includePeriod: boolean
}) {
  const t = useMobileTranslation()
  const reset = resetTime(meter.resetsAt, now, t)
  const value = remaining(meter, now)
  const period = windowName(meter.minutes, t)
  const label =
    meter.model && includePeriod ? meter.model + ' · ' + period : (meter.model ?? period)
  return (
    <View style={styles.meter}>
      <View style={styles.row}>
        <Text style={styles.label} maxFontSizeMultiplier={1} numberOfLines={1} adjustsFontSizeToFit>
          {label}
        </Text>
        <Text style={styles.reset} maxFontSizeMultiplier={1} numberOfLines={1} adjustsFontSizeToFit>
          {reset}
        </Text>
        <Text style={styles.value} maxFontSizeMultiplier={1}>
          {value === null ? '—' : String(value) + '%'}
        </Text>
      </View>
      <Track value={value} provider={provider} />
    </View>
  )
}

const agPeriods = [300, 10080]

function Provider({
  group,
  now,
  period,
  setPeriod
}: {
  group: RearUsageGroup
  now: number
  period: number | null
  setPeriod: (n: number | null) => void
}) {
  const t = useMobileTranslation()
  const { provider, meters, state, plan } = group
  const ag = provider === 'antigravity'
  const rows = ag ? antigravityRows(meters) : null
  const shown =
    rows && period !== null ? meters.filter((meter) => meter.minutes === period) : meters
  const note =
    state === 'unverified'
      ? t('rear.unverified', 'Account unverified')
      : state === 'unavailable'
        ? t('rear.unavailable', 'Unavailable')
        : state === 'unsupported'
          ? t('rear.unsupported', 'Not supported')
          : state === 'loading'
            ? t('rear.loading', 'Loading…')
            : state === 'stale'
              ? t('rear.stale', 'Last reading')
              : plan
  return (
    <View style={[styles.provider, provider !== 'claude' && styles.divider]}>
      <View style={styles.row}>
        {provider === 'codex' ? (
          <OpenAIIcon size={15} color={colors.textSecondary} />
        ) : (
          <MobileAgentIcon agentId={provider} size={15} />
        )}
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1} style={styles.name}>
          {rows && note
            ? t('rear.agyStatus', 'AGY · {{status}}', { status: note })
            : names[provider]}
        </Text>
        {!rows && note && (
          <Text
            style={styles.note}
            numberOfLines={1}
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1}
          >
            {note}
          </Text>
        )}
        {rows &&
          agPeriods.map((minutes) => {
            const selected = minutes === period
            const Chevron = selected ? ChevronUp : ChevronDown
            const color = selected ? inks.antigravity : colors.textSecondary
            return (
              <Pressable
                key={minutes}
                accessibilityRole="button"
                accessibilityState={{ expanded: selected }}
                onPress={() => setPeriod(selected ? null : minutes)}
                style={[styles.column, styles.period]}
                hitSlop={spacing.xxs}
              >
                <Text
                  style={[styles.periodLabel, { color }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={1}
                >
                  {windowName(minutes, t)}
                </Text>
                <Chevron size={11} color={color} />
              </Pressable>
            )
          })}
      </View>
      {rows && period === null
        ? rows.map(([model, windows]) => (
            <View key={model} style={[styles.meter, styles.row]}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1}
                adjustsFontSizeToFit
                style={styles.model}
              >
                {model}
              </Text>
              {agPeriods.map((minutes) => {
                const value = remaining(windows.get(minutes), now)
                const percent = value === null ? '—' : String(value) + '%'
                return (
                  <Pressable
                    key={minutes}
                    style={styles.column}
                    accessibilityRole="button"
                    accessibilityLabel={[model, windowName(minutes, t), percent].join(' ')}
                    onPress={() => setPeriod(minutes)}
                  >
                    <Text style={[styles.value, styles.cellValue]} maxFontSizeMultiplier={1}>
                      {percent}
                    </Text>
                    <Track value={value} provider={provider} />
                  </Pressable>
                )
              })}
            </View>
          ))
        : shown.map((meter) => (
            <Meter
              key={meter.id}
              provider={provider}
              meter={meter}
              now={now}
              includePeriod={ag && !rows}
            />
          ))}
    </View>
  )
}

export function RearUsageCard({
  isRear,
  visible,
  source,
  rejected,
  host,
  now,
  unavailable,
  onTasks,
  waiting
}: {
  isRear: boolean
  visible: boolean
  source: RearSource | undefined
  rejected: boolean
  host: { state: ConnectionState; client: RpcClient } | undefined
  now: number
  unavailable: string
  onTasks: () => void
  waiting: number
}) {
  const t = useMobileTranslation()
  const connected = host?.state === 'connected'
  const { snapshot, live, readAt, refreshing, refreshUsage, invalidSnapshot, error } =
    useMobileAccountsSnapshot({
      hostId: source?.hostId ?? '',
      client: connected ? host.client : null,
      connState: host?.state ?? 'disconnected',
      lastConnectedAt: connected ? host.client.getLastConnectedAt() : null
    })
  const [period, setPeriod] = useState<number | null>(null)
  const sources = useMemo(() => (source ? [source] : []), [source])
  const { last, remember } = useRearReadings(sources, 'usage', now)
  const current = useMemo(() => (live && snapshot ? rearUsage(snapshot) : null), [snapshot, live])
  const invalid = invalidSnapshot || rejected
  useEffect(() => {
    if (!source) {
      return
    }
    if (invalid) {
      remember(source, 0, null)
    } else if (current && readAt !== null) {
      remember(source, readAt, { kind: 'usage', groups: current })
    }
  }, [current, invalid, readAt, remember, source])
  if (!visible) {
    return null
  }
  function refresh() {
    if (!source || !host || rejected || !currentSource(source)) {
      return
    }
    if (host.state === 'reconnecting') {
      // Relay drops its backoff on resume. Direct needs focus to wake a dormant Tailnet.
      if (host.client.getActivePath?.() === 'relay') {
        host.client.notifyForeground('app-resume')
      } else {
        host.client.notifyDemand?.()
        host.client.notifyForeground('focus')
      }
    } else if (connected) {
      void refreshUsage()
    }
  }
  const busy = refreshing || host?.state === 'connecting' || host?.state === 'handshaking'
  const canRefresh = !busy && (connected || host?.state === 'reconnecting')
  const cached = !invalid && !current && source ? last(source) : null
  const groups = invalid ? [] : (current ?? cachedGroups(cached?.data, now))
  const codex = groups.find((group) => group.provider === 'codex')?.meters ?? []
  const ag = groups.find((group) => group.provider === 'antigravity')?.meters ?? []
  const active = ag.filter((meter) => meter.minutes === (period ?? 300))
  const pool = active.length ? active : ag
  const dial = (provider: 'codex' | 'antigravity', meter: RearMeter | undefined) => {
    const value = remaining(meter, now)
    return {
      color: inks[provider],
      fraction: value !== null ? value / 100 : null,
      label:
        provider === 'codex' ? (
          <OpenAIIcon size={22} color={colors.textSecondary} />
        ) : (
          <MobileAgentIcon agentId={provider} size={23} />
        ),
      value: value === null ? '—' : String(value) + '%'
    }
  }
  return (
    <RearPanel
      isRear={isRear}
      top={dial('codex', codex.find((meter) => meter.minutes === 10080) ?? codex[0])}
      bottom={dial('antigravity', pool.find((meter) => meter.model === 'Gemini') ?? pool[0])}
    >
      <View style={styles.header}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1} style={styles.title}>
          {t('rear.usage', 'Quota')}
        </Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={styles.hint} maxFontSizeMultiplier={1}>
          {cached
            ? t('rear.cached', 'Cached {{time}}', { time: readingTime(cached.at) })
            : t('rear.left', 'Left')}
        </Text>
        <PinButton />
        <Pressable
          onPress={onTasks}
          accessibilityRole="button"
          hitSlop={spacing.xs}
          style={styles.tasks}
        >
          {waiting > 0 && <View style={styles.dot} />}
          <Text maxFontSizeMultiplier={1} style={styles.link}>
            {t('rear.tasks', 'Tasks')}
          </Text>
        </Pressable>
        <Pressable
          disabled={!canRefresh}
          accessibilityRole="button"
          accessibilityLabel={t('rear.refresh', 'Refresh')}
          hitSlop={spacing.xs}
          style={styles.refresh}
          onPress={refresh}
        >
          {busy ? (
            <ActivityIndicator color={colors.textSecondary} size={15} />
          ) : (
            <RefreshCw size={15} color={canRefresh ? colors.textSecondary : colors.textMuted} />
          )}
        </Pressable>
      </View>
      {groups.length ? (
        <ScrollView
          style={styles.scroller}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
        >
          {groups.map((group) => (
            <Provider
              key={group.provider}
              group={group}
              now={now}
              period={period}
              setPeriod={setPeriod}
            />
          ))}
        </ScrollView>
      ) : (
        <View style={styles.empty}>
          <Text style={styles.emptyText} maxFontSizeMultiplier={1.1}>
            {!connected
              ? unavailable
              : error || invalid
                ? t('rear.unavailable', 'Unavailable')
                : t('rear.loading', 'Loading…')}
          </Text>
        </View>
      )}
    </RearPanel>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 28, gap: spacing.xsm },
  title: { ...type.rowTitle, color: colors.textPrimary, fontWeight: '700' },
  hint: { ...type.meta, color: colors.textMuted, flex: 1 },
  tasks: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs
  },
  link: { ...type.meta, color: colors.textSecondary, fontWeight: '500' },
  dot: { width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.agentQuestion },
  refresh: { width: 24, height: 28, justifyContent: 'center', alignItems: 'center' },
  scroller: { flex: 1 },
  list: { flexGrow: 1, justifyContent: 'space-between' },
  provider: { paddingVertical: spacing.xs },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.borderSubtle },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { ...type.sectionHeader, fontWeight: '600', color: colors.textPrimary, flex: 1 },
  note: { ...type.meta, color: colors.textSecondary, maxWidth: '49%' },
  period: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs,
    minHeight: 19
  },
  periodLabel: { ...type.meta, flexShrink: 1 },
  model: { ...type.meta, color: colors.textPrimary, flex: 1 },
  column: { width: '26%', paddingHorizontal: spacing.xxs },
  cellValue: { textAlign: 'center' },
  meter: { marginTop: spacing.xxs },
  label: { ...type.meta, color: colors.textPrimary, flexShrink: 1 },
  reset: { ...type.meta, flex: 1, textAlign: 'right', color: colors.textSecondary },
  value: {
    ...type.meta,
    fontWeight: '700',
    textAlign: 'right',
    minWidth: 33,
    color: colors.textPrimary
  },
  track: {
    height: 4,
    borderRadius: radii.pill,
    overflow: 'hidden',
    backgroundColor: colors.borderSubtle
  },
  fill: { height: '100%', borderRadius: radii.pill },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyText: { ...type.rowTitle, color: colors.textSecondary }
})
