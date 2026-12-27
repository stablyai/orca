import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { homeWorktreeCountsKey } from '../host-screen/catalog/host-list-queries'
import * as SplashScreen from 'expo-splash-screen'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import { startDeviceStore } from '../device-store/device-store'
import { useAppActive, useNow } from '../hooks/use-now'
import { useHomeWorktreeInfo } from '../home/use-home-wsl-agents'
import { startMobileUiLanguage } from '../i18n/ui-language-preference'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostConnectionInvalidation } from '../query/host-connection-invalidation'
import { useHostEventStreamReady } from '../query/host-event-router'
import { OrcaQueryProvider } from '../query/orca-query-provider'
import { paletteForScheme, type, spacing, radii } from '../theme/mobile-theme'
import { RpcClientProvider } from '../transport/connection/client-context'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import { readingTime } from './rear-cache'
import { useRearCatalog, type RearCatalog } from './use-rear-catalog'
import { useRearReadings } from './use-rear-readings'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { agentStateLabel } from '../worktree/agent-lineage/agent-row-display'
import { rearStatus } from './rear-status'
import { PinButton, RearPanel } from './RearPanel'
import { RearUsageCard } from './RearUsageCard'

const colors = paletteForScheme('light')
const languages = startMobileUiLanguage()

function Events({ hostId, client }: { hostId: string; client: RpcClient }) {
  useHostConnectionInvalidation(hostId, client)
  const stream = useHostEventStreamReady(hostId, client)
  const query = useQueryClient()
  useEffect(() => {
    if (stream) {
      return
    }
    const timer = setInterval(() => {
      if (client.getState() === 'connected') {
        void query.refetchQueries(
          { queryKey: homeWorktreeCountsKey(hostId), exact: true },
          { cancelRefetch: false }
        )
      }
    }, 15000)
    return () => clearInterval(timer)
  }, [client, hostId, query, stream])
  return null
}

type TaskStatus = ReturnType<typeof rearStatus>

// Save counts even while the quota tab is showing.
function useTaskCounts(
  sources: RearCatalog['sources'],
  status: TaskStatus,
  rejected: ReadonlySet<string>,
  now: number
) {
  const { rows, live } = status
  const { last, remember } = useRearReadings(sources, 'tasks', now)
  useEffect(() => {
    for (const source of sources) {
      const entry = status.counts.find(({ hostId }) => hostId === source.hostId)
      if (rejected.has(source.hostId)) {
        remember(source, 0, null)
      } else if (entry?.at !== undefined) {
        remember(source, entry.at, entry.summary)
      }
    }
  }, [rejected, remember, sources, status.counts])
  // Never count old agents alongside current ones, or show a cached alert as live.
  const prior = !live
    ? sources.flatMap((source) => {
        if (rejected.has(source.hostId)) {
          return []
        }
        const reading = last(source)
        return reading?.data.kind === 'tasks' ? [{ ...reading.data, at: reading.at }] : []
      })
    : []
  const cachedAt = prior.length ? Math.min(...prior.map((entry) => entry.at)) : null
  const running = status.running + prior.reduce((sum, entry) => sum + entry.running, 0)
  const waiting = status.waiting + prior.reduce((sum, entry) => sum + entry.waiting, 0)
  const done = status.done + prior.reduce((sum, entry) => sum + entry.done, 0)
  const count = rows.length + prior.reduce((sum, entry) => sum + entry.total, 0)
  const hasCounts = live > 0 || cachedAt !== null
  return { running, waiting, done, count, hasCounts, cachedAt }
}

function TaskFocus({
  rows,
  cachedAt,
  empty
}: {
  rows: TaskStatus['rows']
  cachedAt: number | null
  empty: string
}) {
  const t = useMobileTranslation()
  const [selected, setSelected] = useState(0)
  useEffect(() => {
    if (selected === 0) {
      return
    }
    const timer = setTimeout(() => setSelected(0), 12000)
    return () => clearTimeout(timer)
  }, [selected])
  const index = selected < rows.length ? selected : 0
  const row = rows[index]
  const title = !row
    ? cachedAt !== null
      ? t('rear.cached', 'Cached {{time}}', { time: readingTime(cachedAt) })
      : empty
    : row.activity === 'edit'
      ? t('rear.edit', 'Editing files')
      : row.activity === 'read'
        ? t('rear.read', 'Reading files')
        : row.activity === 'run'
          ? t('rear.run', 'Running command')
          : agentStateLabel(row.state, t)
  const ink =
    row?.state === 'failed'
      ? colors.statusRed
      : row?.state === 'done'
        ? colors.statusGreen
        : row?.state === 'working' || row?.state === 'monitoring'
          ? colors.agentWorking
          : row?.state === 'waiting' || row?.state === 'blocked' || row?.state === 'permission'
            ? colors.agentQuestionText
            : colors.textSecondary
  return (
    <Pressable
      style={styles.hero}
      onPress={() => setSelected((index + 1) % Math.max(1, rows.length))}
      disabled={rows.length < 2}
    >
      {row && (
        <View style={styles.line}>
          <Text numberOfLines={1} style={styles.agent} maxFontSizeMultiplier={1.15}>
            {row.name}
          </Text>
          {rows.length > 1 && (
            <Text style={styles.meta} maxFontSizeMultiplier={1.15}>
              {index + 1} / {rows.length} ›
            </Text>
          )}
        </View>
      )}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.15}
        style={[styles.title, { color: ink }]}
      >
        {title}
      </Text>
    </Pressable>
  )
}

function Board({ catalog }: { catalog: RearCatalog }) {
  const t = useMobileTranslation()
  const { sources, usage } = catalog
  const ids = useMemo(() => sources.map((source) => source.hostId), [sources])
  const hosts = useMemo(() => ids.map((id) => ({ id })), [ids])
  const clients = useAllHostClients(ids, { closeUnusedOnRelease: true })
  const hostStates = useMemo(
    () => Object.fromEntries(clients.map((host) => [host.hostId, host.state])),
    [clients]
  )
  const isLive = useCallback(
    (id: string, at: number) => {
      const since = clients.find((host) => host.hostId === id)?.client.getLastConnectedAt()
      return since != null && at >= since
    },
    [clients]
  )
  const worktreeInfo = useHomeWorktreeInfo(clients, isLive, true, hostStates)
  const now = useNow(15000)
  const status = useMemo(
    () => rearStatus({ hosts, hostStates, worktreeInfo, now }),
    [hosts, hostStates, worktreeInfo, now]
  )
  const [showTasks, setShowTasks] = useState(false)
  const [landscape, setLandscape] = useState(true)
  const usageHost = clients.find((client) => client.hostId === usage?.hostId)
  const rejected = useMemo(
    () =>
      new Set(
        clients
          .filter((host) => host.pairingRejected || host.state === 'auth-failed')
          .map((host) => host.hostId)
      ),
    [clients]
  )
  const usageRejected = usage !== undefined && rejected.has(usage.hostId)
  const { rows, live, total } = status
  const { running, waiting, done, count, hasCounts, cachedAt } = useTaskCounts(
    sources,
    status,
    rejected,
    now
  )
  const connecting = clients.some(
    ({ state }) => state === 'connecting' || state === 'handshaking' || state === 'reconnecting'
  )
  const pending = clients.some(
    ({ state, hostId }) => state === 'connected' && !worktreeInfo[hostId]
  )
  const empty = !catalog.paired
    ? t('rear.pair', 'Pair in Orca Rear')
    : !total
      ? t('rear.offline', 'Offline')
      : rejected.size > 0
        ? t('rear.repair', 'Pair again')
        : live
          ? t('rear.idle', 'No agents')
          : pending || connecting
            ? t('rear.connecting', 'Connecting…')
            : t('rear.offline', 'Offline')
  return (
    <View
      style={styles.root}
      onLayout={({ nativeEvent: { layout } }) => setLandscape(layout.width > layout.height)}
    >
      {clients.map(({ hostId, client }) => (
        <Events key={hostId} hostId={hostId} client={client} />
      ))}
      <View style={[styles.panel, landscape ? styles.rear : styles.preview]}>
        <RearUsageCard
          key={usage?.hostId ?? 'offline'}
          isRear={landscape}
          visible={!showTasks}
          source={usage}
          rejected={usageRejected}
          host={usageRejected ? undefined : usageHost}
          now={now}
          unavailable={
            !catalog.paired
              ? t('rear.pair', 'Pair in Orca Rear')
              : usageRejected
                ? t('rear.repair', 'Pair again')
                : !usage || usageHost?.state === 'disconnected'
                  ? t('rear.offline', 'Offline')
                  : t('rear.connecting', 'Connecting…')
          }
          onTasks={() => setShowTasks(true)}
          waiting={status.waiting}
        />
        {showTasks && (
          <RearPanel
            isRear={landscape}
            top={{
              color: colors.accentBlue,
              label: <Text style={styles.meta}>{t('rear.active', 'Active')}</Text>,
              value: hasCounts ? String(running) : '—',
              fraction: count ? running / count : null
            }}
            bottom={{
              color: colors.statusGreen,
              label: <Text style={styles.meta}>{t('rear.done', 'Done')}</Text>,
              value: hasCounts ? String(done) : '—',
              fraction: count ? done / count : null
            }}
          >
            <View style={styles.progress}>
              <View style={styles.line}>
                <View style={styles.brand}>
                  <OrcaLogo size={15} color={colors.textPrimary} />
                  <Text style={styles.meta} maxFontSizeMultiplier={1.15}>
                    {t('rear.brand', 'Orca')}
                  </Text>
                  <View
                    style={[
                      styles.dot,
                      {
                        backgroundColor: live
                          ? live === total
                            ? colors.statusGreen
                            : colors.statusAmber
                          : colors.textSecondary
                      }
                    ]}
                  />
                  <PinButton />
                  {total > 1 && (
                    <Text style={styles.meta} maxFontSizeMultiplier={1.15}>
                      {live}/{total}
                    </Text>
                  )}
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowTasks(false)}
                  hitSlop={spacing.sm}
                  style={styles.back}
                >
                  <Text style={styles.link} maxFontSizeMultiplier={1.1}>
                    {t('rear.usage', 'Quota')} ›
                  </Text>
                </Pressable>
              </View>
              <TaskFocus rows={rows} cachedAt={cachedAt} empty={empty} />
              {hasCounts ? (
                <View style={styles.line}>
                  <Text style={styles.meta} maxFontSizeMultiplier={1.1}>
                    {t('rear.active', 'Active')} {running}
                  </Text>
                  <Text
                    style={[styles.meta, waiting > 0 && { color: colors.agentQuestionText }]}
                    maxFontSizeMultiplier={1.1}
                  >
                    {t('rear.wait', 'Wait')} {waiting}
                  </Text>
                  <Text style={styles.meta} maxFontSizeMultiplier={1.1}>
                    {t('rear.done', 'Done')} {done}
                  </Text>
                </View>
              ) : (
                <Text style={styles.meta} numberOfLines={1} adjustsFontSizeToFit>
                  {t('rear.boardName', 'Orca Board')}
                </Text>
              )}
            </View>
          </RearPanel>
        )}
      </View>
    </View>
  )
}

function ActiveBoard() {
  const catalog = useRearCatalog()
  useEffect(startDeviceStore, [])
  const t = useMobileTranslation()
  if (!catalog) {
    return (
      <View style={styles.starting}>
        <Text style={styles.meta}>{t('rear.loading', 'Loading…')}</Text>
      </View>
    )
  }
  return (
    <RpcClientProvider key={catalog.key}>
      <OrcaQueryProvider>
        <Board catalog={catalog} />
      </OrcaQueryProvider>
    </RpcClientProvider>
  )
}

export function RearBoard() {
  const active = useAppActive()
  return (
    <View style={styles.root} onLayout={() => void languages.then(() => SplashScreen.hideAsync())}>
      {active && <ActiveBoard />}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: paletteForScheme('dark').bgBase, justifyContent: 'center' },
  starting: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    backgroundColor: colors.bgBase
  },
  panel: {
    backgroundColor: colors.bgBase,
    overflow: 'hidden'
  },
  rear: { width: '100%', height: '100%' },
  preview: {
    width: '96%',
    maxWidth: 410,
    aspectRatio: 976 / 596,
    borderRadius: radii.floating,
    alignSelf: 'center'
  },
  progress: { flex: 1, justifyContent: 'space-between', paddingVertical: spacing.xs },
  back: { minHeight: 27, justifyContent: 'center' },
  link: { ...type.sectionHeader, color: colors.accentBlue },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { height: 6, width: 6, borderRadius: 3 },
  meta: { ...type.meta, color: colors.textSecondary },
  agent: { ...type.navTitle, flexShrink: 1, color: colors.textPrimary },
  title: { ...type.pageTitle },
  hero: { gap: spacing.xs, flex: 1, justifyContent: 'center' }
})
