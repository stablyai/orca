import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { homeWorktreeCountsKey } from '../host-screen/catalog/host-list-queries'
import * as SplashScreen from 'expo-splash-screen'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import { useAppActive, useNow } from '../hooks/use-now'
import { useHomeWorktreeInfo } from '../home/use-home-wsl-agents'
import { loadHostCatalog } from '../host-catalog/host-store'
import { selectConnectableHostProfiles } from '../host-catalog/host-catalog-selection'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { startMobileUiLanguage } from '../i18n/ui-language-preference'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostConnectionInvalidation } from '../query/host-connection-invalidation'
import { useHostEventStreamReady } from '../query/host-event-router'
import { OrcaQueryProvider } from '../query/orca-query-provider'
import { paletteForScheme, type, spacing, radii } from '../theme/mobile-theme'
import { RpcClientProvider } from '../transport/connection/client-context'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import { selectHomeAutoConnectHostIds } from '../transport/hosts/home-host-auto-connect'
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

function Board({ catalog }: { catalog: HostCatalogEntry[] }) {
  const t = useMobileTranslation()
  const hosts = useMemo(() => selectConnectableHostProfiles(catalog), [catalog])
  const ids = useMemo(() => selectHomeAutoConnectHostIds(hosts), [hosts])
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
  const [selected, setSelected] = useState(0)
  useEffect(() => {
    if (selected === 0) {
      return
    }
    const timer = setTimeout(() => setSelected(0), 12000)
    return () => clearTimeout(timer)
  }, [selected])
  const [landscape, setLandscape] = useState(true)
  const usageHost = clients.find((client) => client.state === 'connected')
  const { rows, live, total, running, waiting, done } = status
  const index = selected < rows.length ? selected : 0
  const row = rows[index]
  const connecting = clients.some(
    ({ state }) => state === 'connecting' || state === 'handshaking' || state === 'reconnecting'
  )
  const pending = clients.some(
    ({ state, hostId }) => state === 'connected' && !worktreeInfo[hostId]
  )
  const empty = !catalog.length
    ? t('rear.pair', 'Pair in Orca Rear')
    : !total
      ? t('rear.repair', 'Pair again')
      : live
        ? t('rear.idle', 'No agents')
        : pending || connecting
          ? t('rear.connecting', 'Connecting…')
          : t('rear.offline', 'Offline')
  const title = !row
    ? empty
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
    <View
      style={styles.root}
      onLayout={({ nativeEvent: { layout } }) => setLandscape(layout.width > layout.height)}
    >
      {clients.map(({ hostId, client }) => (
        <Events key={hostId} hostId={hostId} client={client} />
      ))}
      <View style={[styles.panel, landscape ? styles.rear : styles.preview]}>
        {!showTasks ? (
          <RearUsageCard
            key={usageHost?.hostId ?? 'offline'}
            isRear={landscape}
            host={usageHost}
            now={now}
            unavailable={empty}
            onTasks={() => setShowTasks(true)}
            waiting={waiting}
          />
        ) : (
          <RearPanel
            isRear={landscape}
            top={{
              color: colors.accentBlue,
              label: <Text style={styles.meta}>{t('rear.active', 'Active')}</Text>,
              value: live ? String(running) : '—',
              fraction: rows.length ? running / rows.length : null
            }}
            bottom={{
              color: colors.statusGreen,
              label: <Text style={styles.meta}>{t('rear.done', 'Done')}</Text>,
              value: live ? String(done) : '—',
              fraction: rows.length ? done / rows.length : null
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
              {live > 0 ? (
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

export function RearBoard() {
  const active = useAppActive()
  const [catalog, setCatalog] = useState<HostCatalogEntry[] | null>(null)
  useEffect(() => {
    if (!active) {
      return
    }
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    // Pairing can finish on the front screen while this process stays resumed.
    async function refresh() {
      const hosts = await loadHostCatalog().catch(() => [])
      if (cancelled) {
        return
      }
      setCatalog(hosts)
      retry = setTimeout(refresh, hosts.length ? 30000 : 4000)
    }
    void refresh()
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [active])
  return (
    <View style={styles.root} onLayout={() => void languages.then(() => SplashScreen.hideAsync())}>
      {active && catalog && (
        <RpcClientProvider>
          <OrcaQueryProvider>
            <Board catalog={catalog} />
          </OrcaQueryProvider>
        </RpcClientProvider>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: paletteForScheme('dark').bgBase, justifyContent: 'center' },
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
