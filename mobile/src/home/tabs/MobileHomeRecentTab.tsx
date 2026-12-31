import { Inbox } from 'lucide-react-native'
import { useMemo, useState } from 'react'
import { Animated as ScrollAnimated, Text, View } from 'react-native'
import { SectionHeader } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ForceReconnect } from '../../transport/connection/rpc-client-context-contract'
import { selectUpdatesBucket } from '../bots/home-bot-buckets'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { resolveEffectiveBotFolders, useHomeLocalFolders } from '../bots/home-local-folders'
import { buildBotFolderNameByRowKey, MobileBotSourceTag } from '../bots/MobileBotSourceTag'
import { sameNameKeys } from '../bots/MobileHomeBotRow'
import { MobileHomeCompactBotRow } from '../bots/MobileHomeCompactBotRow'
import { useHomeBotPins } from '../bots/use-home-bot-pins'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useHomeBotsGate } from './MobileHomeBotsGate'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useWhileActive } from './use-while-active'

/**
 * Recent tab:
 * - Zero bottom-bar badge; chronological 24-hour recap of all non-`need_you` bot activity.
 * - Includes read reports, completion receipts, unread, and working rows.
 * - Collapsed-by-default "Inactive 7d+" section at the bottom for discovering stale bots.
 */
export function MobileHomeRecentTab(props: {
  data: MobileHomeData
  bottomInset: number
  active: boolean
  onPairDesktop: () => void
  onReconnect: ForceReconnect
  onOpenFeed: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const tabTitle = useMobileHomeTabTitle()
  const { data, active, onOpenBot } = props
  const [dormantExpanded, setDormantExpanded] = useState(false)

  const listedRows = useWhileActive(data.bots.rows, active)
  const folderSource = useWhileActive(data.bots.folderSource, active)
  const askingBotIds = useWhileActive(data.needsYou.askingBotIds, active)
  const activeNow = useWhileActive(data.agentList.now, active)
  const localFoldersConfig = useHomeLocalFolders()

  const effectiveFolders = useMemo(
    () => resolveEffectiveBotFolders({ localConfig: localFoldersConfig, folderSource }),
    [localFoldersConfig, folderSource]
  )
  const activeFolders = effectiveFolders.folders

  const { places, overlay, onPin } = useHomeBotPins(
    listedRows,
    folderSource,
    0,
    null,
    {
      onOpenBot: props.onOpenBot,
      clientOf: (pairedHostId) =>
        data.allClients.find((entry) => entry.hostId === pairedHostId)?.client ?? null
    },
    activeFolders
  )

  const folderNameByRowKey = useMemo(
    () => buildBotFolderNameByRowKey(activeFolders),
    [activeFolders]
  )

  const bucket = useMemo(
    () => selectUpdatesBucket(listedRows, askingBotIds, activeNow),
    [listedRows, askingBotIds, activeNow]
  )
  const named = useMemo(() => sameNameKeys(listedRows), [listedRows])

  const header = <MobileHomeTabHeader title={t('home.tabs.recent', 'Recent')} tabTitle={tabTitle} />
  const gate = useHomeBotsGate({
    data,
    icon: Inbox,
    tabTitle,
    bottomInset: props.bottomInset,
    onPairDesktop: props.onPairDesktop,
    onReconnect: props.onReconnect,
    onOpenFeed: props.onOpenFeed
  })

  if (gate) {
    return (
      <>
        {header}
        {gate}
      </>
    )
  }

  const listStyle = [
    { paddingBottom: props.bottomInset + spacing.md },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]

  const renderRow = (row: HomeBotRow, dimmed = false) => {
    const place = places.get(row.key)
    const folderName = folderNameByRowKey.get(row.key)
    const titleTrailing =
      place || folderName ? (
        <MobileBotSourceTag isPinned={Boolean(place)} folderName={folderName} />
      ) : null

    return (
      <MobileHomeCompactBotRow
        key={row.key}
        row={row}
        askingBotIds={askingBotIds}
        nameComputer={named.has(row.key)}
        place={place}
        onPin={onPin}
        onOpen={onOpenBot}
        dimmed={dimmed}
        titleTrailing={titleTrailing}
      />
    )
  }

  return (
    <>
      {header}
      <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={listStyle}>
        {bucket.recent24h.length === 0 ? (
          bucket.dormant7d.length > 0 ? (
            <View style={styles.emptyBanner}>
              <Text style={styles.emptyBannerText}>
                {t('home.recent.empty24hCompact', 'No bot activity in the last 24 hours')}
              </Text>
            </View>
          ) : (
            <MobileHomeTabEmpty
              icon={Inbox}
              title={t('home.recent.emptyTitle', 'No recent updates')}
              message={t(
                'home.recent.emptyMessage',
                'Completed runs and bot updates from the last 24 hours appear here.'
              )}
            />
          )
        ) : (
          <>
            <MobileHomeSectionHeading
              prominent
              first
              title={t('home.recent.last24Hours', 'Last 24 hours')}
              count={bucket.recent24h.length}
            />
            {bucket.recent24h.map((row) => renderRow(row))}
          </>
        )}
        {bucket.dormant7d.length > 0 ? (
          <>
            <SectionHeader
              variant="prominent"
              title={t('home.recent.inactive7d', 'Inactive 7d+')}
              count={bucket.dormant7d.length}
              expanded={dormantExpanded}
              onToggle={() => setDormantExpanded((prev) => !prev)}
            />
            {dormantExpanded ? bucket.dormant7d.map((row) => renderRow(row, true)) : null}
          </>
        ) : null}
      </ScrollAnimated.ScrollView>
      {overlay}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  emptyBanner: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
    alignItems: 'center'
  },
  emptyBannerText: {
    ...type.rowSubtitle,
    color: colors.textMuted
  }
}))
