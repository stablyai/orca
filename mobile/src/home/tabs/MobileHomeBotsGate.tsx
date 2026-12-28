import type { LucideIcon } from 'lucide-react-native'
import { useMemo } from 'react'
import { Animated as ScrollAnimated, View } from 'react-native'
import { pairedHostIdOfBotsKey } from '../../bots/core/host-bots-read'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ForceReconnect } from '../../transport/connection/rpc-client-context-contract'
import { homeNewBotComputers, type HomeBotsUnavailable } from '../bots/home-bot-rows'
import { HomeBotsReadFailure } from '../bots/HomeBotsReadFailure'
import { homeBotsNotice } from '../bots/home-bots-notice'
import type { MobileHomeData } from '../use-mobile-home-data'
import { FeedSkeletonRows } from './FeedSkeletonRows'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import type { MobileHomeTabTitleState } from './MobileHomeTabHeader'

const LOADING_ROWS = Array.from({ length: 6 }, () => 62)

/**
 * Shared loading / unpaired / unavailable / offline / read-failure gate for Recent and Folders.
 * Returns a fallback element when rows cannot be displayed yet, or null when ready to render.
 */
export function useHomeBotsGate(props: {
  data: MobileHomeData
  icon: LucideIcon
  tabTitle: MobileHomeTabTitleState
  bottomInset: number
  onPairDesktop: () => void
  onReconnect: ForceReconnect
  onOpenFeed: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { data, tabTitle, bottomInset } = props
  const canCreate = useMemo(
    () => homeNewBotComputers(data.bots, t).some((computer) => computer.refusal === undefined),
    [data.bots, t]
  )
  const notice = useMemo(
    () => homeBotsNotice(data.bots, t, false, canCreate),
    [data.bots, t, canCreate]
  )

  if (!data.hostCatalogLoaded || notice.kind === 'waiting') {
    return (
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={t('home.bots.loading', 'Loading bots…')}
        style={styles.loading}
      >
        <FeedSkeletonRows kind="bots" heights={LOADING_ROWS} plain revealed pulse={false} />
      </View>
    )
  }

  if (
    !data.hostCatalogAuthoritative ||
    (notice.kind === 'unavailable' && data.hostCatalog.length > 0)
  ) {
    return (
      <MobileStateView
        icon={props.icon}
        title={t('home.bots.unavailable', 'Bots unavailable')}
        message={t('home.bots.checkComputers', 'Check your computer connections in Feed.')}
        action={{ label: t('home.bots.openFeed', 'Open Feed'), onPress: props.onOpenFeed }}
        bottomInset={bottomInset}
      />
    )
  }

  if (notice.kind === 'failed') {
    return (
      <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={styles.empty}>
        <HomeBotsReadFailure failures={notice.failures} bottomInset={bottomInset} />
      </ScrollAnimated.ScrollView>
    )
  }

  if (notice.kind === 'unavailable' && data.hostCatalog.length === 0) {
    return (
      <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={styles.empty}>
        <MobileStateView
          icon={props.icon}
          title={t('home.bots.pairTitle', 'Bots on your phone')}
          message={t('home.bots.pairComputer', 'Pair a computer to see its bots here.')}
          action={{ label: t('home.desktop.pair', 'Pair computer'), onPress: props.onPairDesktop }}
          bottomInset={bottomInset}
        />
      </ScrollAnimated.ScrollView>
    )
  }

  if (notice.kind === 'offline') {
    const { entry } = notice
    const host = pairedHostIdOfBotsKey(entry.key) ?? entry.key
    const reconnect =
      entry.desktopLabel === undefined && data.sortedHosts.some((item) => item.id === host)
        ? props.onReconnect
        : null
    return (
      <MobileOfflineState
        hostName={entry.label}
        onReconnect={reconnect ? () => void reconnect(host) : null}
        bottomInset={bottomInset}
      />
    )
  }

  if (notice.kind === 'empty') {
    return <MobileHomeTabEmpty icon={props.icon} title={notice.title} message={notice.message} />
  }

  if (notice.kind === 'update') {
    if (notice.entries.length === 1 && notice.entries[0]) {
      return (
        <HostUpdateNotice
          variant="screen"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(notice.entries[0])}
          bottomInset={bottomInset}
        />
      )
    }
    return (
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[styles.updateList, { paddingBottom: bottomInset + spacing.md }]}
      >
        <ListGroup>
          {notice.entries.map((entry) => (
            <HostUpdateNotice
              key={entry.key}
              variant="row"
              feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
              {...homeBotsUpdateTarget(entry)}
            />
          ))}
        </ListGroup>
      </ScrollAnimated.ScrollView>
    )
  }

  return null
}

function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

const stylesSheet = themedStyleSheet(() => ({
  loading: { paddingTop: spacing.sm },
  empty: { flexGrow: 1 },
  updateList: { paddingHorizontal: layout.screenInset }
}))
