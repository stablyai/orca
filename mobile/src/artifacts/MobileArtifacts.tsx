import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { PanelsTopLeft, Files, FileText, RefreshCw, SearchX, X } from 'lucide-react-native'
import { useMemo, useState } from 'react'
import { SectionList, Keyboard, Modal, StyleSheet, View } from 'react-native'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import { MobileStateView } from '../components/feedback/MobileStateView'
import {
  LIST_FACE_INSET,
  LIST_FACE_SLOT,
  ListRow,
  SectionHeader
} from '../components/list/ListGroup'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useNow } from '../hooks/use-now'
import type { HostProfile } from '../host-catalog/host-profile'
import { formatEventTime } from '../i18n/event-time-format'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { radii, spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { artifactList, type MobileArtifact } from './artifact-list'
import { checkArtifactAvailability, type ArtifactOffer } from './use-artifact-hosts'
import { ArtifactViewer } from './ArtifactViewer'

export function MobileArtifacts({
  host,
  isCurrent,
  onClose
}: {
  isCurrent: ArtifactOffer['isCurrent']
  host: HostProfile | undefined
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const [selected, select] = useState<MobileArtifact | null>(null)
  const colors = useMobileColors()
  const insets = useWindowSafeAreaInsets()
  const reduceMotion = useReduceMotion()
  const back = () => (selected ? select(null) : onClose())
  return (
    <Modal
      visible
      animationType={reduceMotion ? 'none' : 'slide'}
      onRequestClose={back}
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: colors.groupedPage,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right
        }}
      >
        <View style={{ flex: 1 }}>
          <View
            style={{ flex: 1 }}
            accessibilityElementsHidden={!!selected}
            importantForAccessibility={selected ? 'no-hide-descendants' : 'auto'}
          >
            {host ? (
              <ArtifactLibrary
                visible={!selected}
                host={host}
                isCurrent={isCurrent}
                onClose={onClose}
                onSelect={select}
              />
            ) : selected ? null : (
              <MobileStateView
                title={t('artifacts.offline', 'Computer disconnected')}
                message={t('artifacts.reconnect', 'Reconnect your computer to see its artifacts.')}
                action={{ label: t('artifacts.close', 'Close artifacts'), onPress: onClose }}
              />
            )}
          </View>
          {selected ? (
            <View
              style={[StyleSheet.absoluteFill, { backgroundColor: colors.bgBase }]}
              accessibilityViewIsModal
            >
              <ArtifactViewer item={selected} onBack={back} />
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  )
}

function ArtifactLibrary({
  visible,
  host,
  isCurrent,
  onClose,
  onSelect
}: {
  visible: boolean
  isCurrent: ArtifactOffer['isCurrent']
  host: HostProfile
  onClose: () => void
  onSelect: (item: MobileArtifact) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(libraryStyles)
  const now = useNow(60_000, visible)
  const { contentMaxWidth } = useResponsiveLayout()
  const [search, setSearch] = useState('')
  const { client, clientId } = useHostClient(host.id)
  const queryClient = useQueryClient()
  const queryKey = ['mobile-artifacts', host.id, clientId]
  const query = useInfiniteQuery({
    queryKey,
    enabled: visible && !!client,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      if (!client) {
        throw new Error('Disconnected')
      }
      if (!isCurrent(host.id, client)) {
        const session = await checkArtifactAvailability(client)
        if (
          !session ||
          signal.aborted ||
          client.getState() !== 'connected' ||
          session.connectedAt !== client.getLastConnectedAt() ||
          session.generation !== client.getGeneration?.()
        ) {
          throw new Error('Artifacts unavailable')
        }
      }
      return runRpcOperation(client, artifactList, pageParam ? { cursor: pageParam } : {}, {
        signal,
        failWhenDisconnected: true,
        timeoutMs: 65000
      })
    },
    getNextPageParam: (page, _pages, _last, cursors) => {
      const cursor = page.status === 'ok' && page.value.nextCursor
      return cursor && !cursors.includes(cursor) ? cursor : undefined
    }
  })
  const pages = query.data?.pages
  const unavailable = pages?.find((page) => page.status !== 'ok')?.status
  const items = useMemo(() => {
    const bySlug = new Map<string, MobileArtifact>()
    for (const page of pages ?? []) {
      if (page.status !== 'ok') {
        continue
      }
      for (const item of page.value.artifacts) {
        if (!bySlug.has(item.artifact.slug)) {
          bySlug.set(item.artifact.slug, item)
        }
      }
    }
    return [...bySlug.values()].sort((a, b) => b.updated - a.updated)
  }, [pages])
  const needle = search.trim().toLowerCase()
  const today = new Date(now).setHours(0, 0, 0, 0)
  const groups = useMemo(() => {
    if (needle) {
      const matches = items.filter((item) => item.searchText.includes(needle))
      return matches.length
        ? [{ key: 'results', title: t('artifacts.results', 'Search results'), data: matches }]
        : []
    }
    const week = new Date(today)
    week.setDate(week.getDate() - 7)
    const sections: { key: string; title: string; data: MobileArtifact[] }[] = [
      { key: 'today', title: t('artifacts.today', 'Today'), data: [] },
      { key: 'week', title: t('artifacts.week', 'Previous 7 days'), data: [] },
      { key: 'older', title: t('artifacts.older', 'Older'), data: [] }
    ]
    for (const item of items) {
      const section = item.updated >= today ? 0 : item.updated >= week.getTime() ? 1 : 2
      sections[section].data.push(item)
    }
    return sections.filter((section) => section.data.length > 0)
  }, [items, needle, t, today])
  const refresh = () => {
    if (query.isFetching) {
      return
    }
    // Refresh starts a new cursor chain instead of replaying every previously loaded page.
    if (pages && pages.length > 1) {
      void queryClient.resetQueries({ queryKey, exact: true })
    } else {
      void query.refetch({ cancelRefetch: false })
    }
  }
  const retry = t('artifacts.retry', 'Try again')
  const failed = query.isError && !query.isFetchNextPageError
  return (
    <>
      <NavBar
        grouped
        style={styles.header}
        title={t('home.more.artifacts', 'Artifacts')}
        subtitle={host.name}
        leading={
          <NavBarButton
            icon={X}
            accessibilityLabel={t('artifacts.close', 'Close artifacts')}
            onPress={onClose}
          />
        }
        trailing={
          <NavBarButton
            icon={RefreshCw}
            accessibilityLabel={t('artifacts.refresh', 'Refresh artifacts')}
            onPress={refresh}
            disabled={query.isFetching}
          />
        }
        accessory={
          items.length && !unavailable && !failed ? (
            <View style={[styles.column, { maxWidth: contentMaxWidth }]}>
              <MobileSearchField
                value={search}
                onChangeText={setSearch}
                placeholder={t('artifacts.search', 'Search artifacts')}
                style={styles.search}
              />
            </View>
          ) : undefined
        }
      />
      {query.isPending ? (
        <MobileStateView loading title={t('artifacts.loading', 'Loading artifacts…')} />
      ) : unavailable || failed ? (
        <MobileStateView
          title={
            unavailable === 'reconnect-required'
              ? t('artifacts.signIn', 'Sign in on your computer')
              : t('artifacts.error', 'Couldn’t load artifacts')
          }
          message={
            unavailable === 'disabled'
              ? t('artifacts.disabled', 'Artifact sharing is off on this computer.')
              : unavailable === 'unconfigured'
                ? t('artifacts.unconfigured', 'Artifacts aren’t configured on this computer.')
                : unavailable === 'reconnect-required'
                  ? t('artifacts.signInHint', 'Sign in to Orca on {{host}}, then try again.', {
                      host: host.name
                    })
                  : undefined
          }
          action={{ label: retry, onPress: refresh }}
        />
      ) : (
        <SectionList
          sections={groups}
          stickySectionHeadersEnabled={false}
          renderSectionHeader={({ section }) => (
            <SectionHeader
              title={section.title}
              count={needle ? section.data.length : undefined}
              accessibilityLabel={section.title}
              first={section === groups[0]}
            />
          )}
          keyExtractor={(item) => item.artifact.slug}
          style={[styles.column, { maxWidth: contentMaxWidth }]}
          contentContainerStyle={styles.content}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          onRefresh={refresh}
          refreshing={query.isRefetching}
          ListEmptyComponent={
            needle ? (
              <MobileStateView
                icon={SearchX}
                title={t('artifacts.noResults', 'No matches in loaded artifacts')}
                action={{
                  label: t('artifacts.clear', 'Clear search'),
                  onPress: () => setSearch('')
                }}
              />
            ) : (
              <MobileStateView
                icon={Files}
                title={t('artifacts.empty', 'No artifacts yet')}
                message={t(
                  'artifacts.emptyHint',
                  'HTML and Markdown files you publish from Orca will appear here.'
                )}
              />
            )
          }
          ListFooterComponent={
            query.hasNextPage ? (
              <ListRow
                accent
                busy={query.isFetching}
                title={
                  query.isFetchingNextPage
                    ? t('artifacts.loading', 'Loading artifacts…')
                    : query.isFetchNextPageError
                      ? t('artifacts.retryMore', 'Try loading more again')
                      : t('artifacts.more', 'Load more artifacts')
                }
                onPress={() => void query.fetchNextPage({ cancelRefetch: false })}
              />
            ) : undefined
          }
          renderItem={({ item, index, section }) => (
            <View
              style={[
                styles.row,
                index === 0 && styles.first,
                index === section.data.length - 1 && styles.last
              ]}
            >
              {index > 0 && <View style={styles.separator} />}
              <ArtifactRow item={item} now={now} onSelect={onSelect} />
            </View>
          )}
        />
      )}
    </>
  )
}

function ArtifactRow({
  item,
  now,
  onSelect
}: {
  item: MobileArtifact
  now: number
  onSelect: (item: MobileArtifact) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const styles = useThemedStyles(libraryStyles)
  const locale = intlLocaleFor(useMobileUiLocale())
  const expired = Date.parse(item.artifact.expiresAt) <= now
  const markdown = item.artifact.sourceContentType === 'text/markdown'
  const Icon = markdown ? FileText : PanelsTopLeft
  const date = formatEventTime(item.updated || Number.NaN, locale, now)
  const title = item.title
  const subtitle = [
    markdown ? 'Markdown' : 'HTML',
    expired ? t('artifacts.expired', 'Link expired') : date
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <ListRow
      navigates={!expired}
      accessible={expired}
      emphasis="content"
      title={title}
      wrapTitle
      titleLines={2}
      leading={
        <View style={styles.tile}>
          <Icon size={19} strokeWidth={1.75} color={colors.textPrimary} />
        </View>
      }
      subtitle={subtitle}
      subtitleColor={expired ? colors.statusAmberText : undefined}
      accessibilityLabel={`${title}, ${subtitle}`}
      onPress={
        expired
          ? undefined
          : () => {
              Keyboard.dismiss()
              onSelect(item)
            }
      }
    />
  )
}

const libraryStyles = themedStyleSheet((colors) => ({
  header: { borderBottomWidth: 0 },
  column: { width: '100%', alignSelf: 'center' },
  search: { marginHorizontal: spacing.lg, marginTop: spacing.sm },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xl
  },
  row: { backgroundColor: colors.sheetGroup, overflow: 'hidden' },
  first: { borderTopLeftRadius: radii.surface, borderTopRightRadius: radii.surface },
  last: { borderBottomLeftRadius: radii.surface, borderBottomRightRadius: radii.surface },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: LIST_FACE_INSET,
    backgroundColor: colors.separator
  },
  tile: {
    width: LIST_FACE_SLOT,
    height: LIST_FACE_SLOT,
    borderRadius: radii.tile,
    backgroundColor: colors.sheetSurface,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
