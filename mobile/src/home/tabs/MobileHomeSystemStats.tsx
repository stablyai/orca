import { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import * as z from 'zod'
import type { SystemStats } from '../../../../src/shared/diagnostics/system-stats-types'
import { formatBytes } from '../../../../src/shared/text/format-bytes'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatHomeAgentTime } from '../../stats/home-stats-total'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'

const POLL_MS = 5_000

const systemStatsSchema: z.ZodType<SystemStats> = z.looseObject({
  hostname: z.string(),
  platform: z.string(),
  uptimeSeconds: z.number(),
  cpu: z.looseObject({
    usagePercent: z.number().nullable(),
    cores: z.number(),
    loadAverage1m: z.number().nullable()
  }),
  memory: z.looseObject({ total: z.number(), used: z.number(), usagePercent: z.number() }),
  disk: z.looseObject({ total: z.number(), free: z.number() }).nullable(),
  battery: z.looseObject({ percent: z.number(), pluggedIn: z.boolean() }).nullable()
})

// Older desktops refuse the method; skip keeps the section hidden for them.
const systemStatsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'stats.system-or-skip',
    method: 'stats.system',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('system-stats', systemStatsSchema)
  })
)

/** Live CPU, memory, disk and battery of one paired computer, polled while visible. */
export function MobileHomeSystemStats(props: { client: RpcClient | null; active: boolean }) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const stats = useSystemStats(props.client, props.active)
  if (!stats) {
    return null
  }
  const { cpu, memory, disk, battery } = stats
  const diskUsed = disk && disk.total > 0 ? ((disk.total - disk.free) / disk.total) * 100 : null
  return (
    <View>
      <MobileHomeSectionHeading
        title={t('home.usage.system.title', 'System')}
        first={false}
        aside={t('home.usage.system.uptime', 'Up {{time}}', {
          time: formatHomeAgentTime(stats.uptimeSeconds * 1000, t)
        })}
      />
      <View style={homeListStyles.group}>
        <StatRow
          label={t('home.usage.system.cpu', 'CPU')}
          percent={cpu.usagePercent}
          detail={t('home.usage.system.cores', '{{cores}} cores', { cores: cpu.cores })}
        />
        <StatRow
          separated
          label={t('home.usage.system.memory', 'Memory')}
          percent={memory.usagePercent}
          detail={t('home.usage.system.ofTotal', '{{used}} of {{total}}', {
            used: formatBytes(memory.used),
            total: formatBytes(memory.total)
          })}
        />
        {disk ? (
          <StatRow
            separated
            label={t('home.usage.system.disk', 'Disk')}
            percent={diskUsed}
            detail={t('home.usage.system.free', '{{free}} free of {{total}}', {
              free: formatBytes(disk.free),
              total: formatBytes(disk.total)
            })}
          />
        ) : null}
        {battery ? (
          <StatRow
            separated
            label={t('home.usage.system.battery', 'Battery')}
            percent={battery.percent}
            lowIsBad
            detail={
              battery.pluggedIn
                ? t('home.usage.system.pluggedIn', 'Plugged in')
                : t('home.usage.system.onBattery', 'On battery')
            }
          />
        ) : null}
      </View>
    </View>
  )
}

function useSystemStats(client: RpcClient | null, active: boolean): SystemStats | null {
  const [stats, setStats] = useState<SystemStats | null>(null)
  const tick = useNow(POLL_MS, active && client != null)
  const inFlight = useRef(false)

  useEffect(() => {
    if (!client || !active || inFlight.current) {
      return
    }
    let cancelled = false
    inFlight.current = true
    systemStatsRead
      .request(client)
      .then((response) => {
        if (!cancelled) {
          const verdict = systemStatsRead.interpret(response)
          setStats(verdict.accepted ? verdict.value : null)
        }
      })
      .catch(() => {
        // A dropped connection keeps the last reading until the next tick.
      })
      .finally(() => {
        inFlight.current = false
      })
    return () => {
      cancelled = true
    }
  }, [client, active, tick])

  return stats
}

function StatRow(props: {
  label: string
  percent: number | null
  detail: string
  separated?: boolean
  /** Battery: an emptying bar is the warning. */
  lowIsBad?: boolean
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const colors = useMobileColors()
  const percent =
    props.percent == null ? null : Math.min(100, Math.max(0, Math.round(props.percent)))
  const color =
    percent == null
      ? colors.textMuted
      : props.lowIsBad
        ? percent <= 20
          ? colors.statusRed
          : colors.statusGreen
        : percent >= 80
          ? colors.statusRed
          : percent >= 60
            ? colors.statusAmber
            : colors.statusGreen
  const value = percent == null ? '—' : `${percent}%`
  return (
    <View
      style={[styles.card, props.separated && styles.cardSeparated]}
      accessible
      accessibilityLabel={[props.label, value, props.detail].join(', ')}
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text style={styles.cardTitle} numberOfLines={1}>
            {props.label}
          </Text>
          <Text style={styles.cardSubtitle} numberOfLines={1}>
            {props.detail}
          </Text>
        </View>
        <Text style={styles.meterValue}>{value}</Text>
      </View>
      <View style={[styles.track, styles.systemTrack]}>
        <View style={[styles.fill, { backgroundColor: color, width: `${percent ?? 0}%` }]} />
      </View>
    </View>
  )
}
