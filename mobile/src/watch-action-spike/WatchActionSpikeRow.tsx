import { useCallback, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Watch } from 'lucide-react-native'
import * as Notifications from 'expo-notifications'
import {
  OrcaWatchActionSpike,
  type WatchActionSpikeNativeEvent
} from '../../modules/orca-watch-action-spike/src/index'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { troubleshootScreenStylesSheet } from '../diagnostics/troubleshoot-screen-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { ensureNotificationPermissions } from '../notifications/delivery-policy/notification-permissions'
import { loadHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import { armWatchActionSpike } from './watch-action-spike-notifications'
import {
  clearWatchActionSpikeResults,
  readWatchActionSpikeResults,
  type WatchActionSpikeResult
} from './watch-action-spike-results'

// 60s outlasts the keychain's short post-lock grace, so a pass there proves locked reads.
const ARM_DELAYS_SECONDS = [15, 60] as const

function time(at: number): string {
  return new Date(at).toLocaleTimeString()
}

function SpikeButton({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(troubleshootScreenStylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      style={({ pressed }) => [styles.diagnosticButton, pressed && styles.diagnosticButtonPressed]}
      onPress={onPress}
    >
      <Watch size={16} color={colors.textPrimary} />
      <Text style={styles.diagnosticButtonLabel}>{label}</Text>
    </Pressable>
  )
}

// ORCA_WATCH_SPIKE builds only: arms a mirrored notification and shows what each Watch tap did.
export function WatchActionSpikeRow() {
  const styles = useThemedStyles(troubleshootScreenStylesSheet)
  const t = useMobileTranslation()
  const [hosts, setHosts] = useState<readonly HostProfile[]>([])
  const [hostIndex, setHostIndex] = useState(0)
  const [status, setStatus] = useState<string | null>(null)
  const [results, setResults] = useState<WatchActionSpikeResult[]>([])
  const [events, setEvents] = useState<WatchActionSpikeNativeEvent[]>([])

  const refresh = useCallback(async () => {
    setResults(await readWatchActionSpikeResults())
    setEvents((await OrcaWatchActionSpike?.readEvents().catch(() => [])) ?? [])
  }, [])

  useEffect(() => {
    void loadHosts()
      .then(setHosts)
      .catch(() => setHosts([]))
    void refresh()
  }, [refresh])

  const host = hosts.length > 0 ? hosts[hostIndex % hosts.length] : null

  const arm = async (seconds: number) => {
    if (!host) {
      setStatus(t('watchActionSpike.noHost', 'No paired host'))
      return
    }
    try {
      const granted = await ensureNotificationPermissions()
      const permission = await Notifications.getPermissionsAsync()
      const permissionLine = t(
        'watchActionSpike.permission',
        'Permission {{status}} · iOS {{iosStatus}} · alert {{alert}} · lock screen {{lockScreen}} · style {{style}}',
        {
          status: permission.status,
          iosStatus: String(permission.ios?.status ?? '?'),
          alert: String(permission.ios?.allowsAlert ?? '?'),
          lockScreen: String(permission.ios?.allowsDisplayOnLockScreen ?? '?'),
          style: String(permission.ios?.alertStyle ?? '?')
        }
      )
      if (!granted) {
        setStatus(
          `${t('watchActionSpike.notificationsOff', 'Notifications are off for this build. Allow them in iOS Settings → Notifications.')}\n${permissionLine}`
        )
        return
      }
      await armWatchActionSpike(host.id, seconds)
      // The count is diagnostic only; the test is armed even when it can't be read.
      const pending = await Notifications.getAllScheduledNotificationsAsync()
        .then((scheduled) => String(scheduled.length))
        .catch(() => '?')
      setStatus(
        `${t(
          'watchActionSpike.armed',
          'Armed. Lock the phone now; the test arrives on your Watch in {{seconds}}s.',
          { seconds }
        )}\n${permissionLine}\n${t('watchActionSpike.pending', '{{count}} scheduled', { count: pending })}`
      )
    } catch (error) {
      setStatus(
        t('watchActionSpike.armFailed', 'Arm failed: {{message}}', {
          message: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }

  const clear = async () => {
    const outcomes = await Promise.allSettled([
      clearWatchActionSpikeResults(),
      OrcaWatchActionSpike?.clearEvents()
    ])
    const failed = outcomes.flatMap((outcome, index) =>
      outcome.status === 'rejected'
        ? [
            index === 0
              ? t('watchActionSpike.results', 'Results')
              : t('watchActionSpike.nativeTimeline', 'Native timeline')
          ]
        : []
    )
    setStatus(
      failed.length > 0
        ? t('watchActionSpike.clearFailed', 'Could not clear: {{what}}', {
            what: failed.join(', ')
          })
        : null
    )
    await refresh()
  }

  return (
    <View>
      <ListGroup style={styles.group}>
        <ListRow
          key="host"
          title={t('watchActionSpike.host', 'Watch test host')}
          value={
            host ? (host.personalName ?? host.name) : t('watchActionSpike.noHost', 'No paired host')
          }
          onPress={hosts.length > 1 ? () => setHostIndex((index) => index + 1) : undefined}
        />
      </ListGroup>
      {ARM_DELAYS_SECONDS.map((seconds) => (
        <SpikeButton
          key={seconds}
          label={t('watchActionSpike.arm', 'Arm Watch test ({{seconds}}s)', { seconds })}
          onPress={() => void arm(seconds)}
        />
      ))}
      <SpikeButton
        label={t('watchActionSpike.refresh', 'Refresh results')}
        onPress={() => void refresh()}
      />
      <SpikeButton
        label={t('watchActionSpike.clear', 'Clear results')}
        onPress={() => void clear()}
      />
      {status ? <Text style={styles.checkDetail}>{status}</Text> : null}
      {results.length > 0 ? (
        <ListGroup style={styles.group}>
          {results.map((result) => (
            <ListRow
              key={`result-${result.at}`}
              title={`${time(result.at)} ${result.action.replace('orca.watch-spike.', '')} → ${result.outcome}`}
              detail={
                <Text style={styles.checkDetail} selectable>
                  {[
                    `total ${result.totalMs}ms · app ${result.appState} · native→JS ${result.nativeToJsMs ?? '?'}ms`,
                    result.path ? `path ${result.path}` : null,
                    result.failedStep ? `failed at ${result.failedStep}` : null,
                    result.replyText !== undefined ? `reply “${result.replyText}”` : null,
                    ...result.steps.map(
                      (step) => `+${step.ms}ms ${step.step}${step.detail ? ` ${step.detail}` : ''}`
                    ),
                    ...result.log.slice(-8)
                  ]
                    .filter(Boolean)
                    .join('\n')}
                </Text>
              }
            />
          ))}
        </ListGroup>
      ) : null}
      {events.length > 0 ? (
        <ListGroup style={styles.group}>
          <ListRow
            key="native"
            title={t('watchActionSpike.nativeTimeline', 'Native timeline')}
            detail={
              <Text style={styles.checkDetail} selectable>
                {events
                  .slice(-16)
                  .map((event) =>
                    [
                      time(event.at),
                      event.kind,
                      event.appState,
                      event.protectedData === undefined ? null : `protected=${event.protectedData}`,
                      event.action?.replace('orca.watch-spike.', ''),
                      event.reason,
                      event.heldMs !== undefined ? `${Math.round(event.heldMs)}ms` : null,
                      event.remainingSec !== undefined
                        ? `bg ${Math.round(event.remainingSec)}s`
                        : null
                    ]
                      .filter(Boolean)
                      .join(' ')
                  )
                  .join('\n')}
              </Text>
            }
          />
        </ListGroup>
      ) : null}
    </View>
  )
}
