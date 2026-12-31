import { feedStartActions } from './feed-start-actions'
import { useMemo, useRef, useState } from 'react'
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native'
import { BottomDrawer, PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeBotRows, spansComputers } from '../bots/MobileHomeBotRow'
import type { HomeSideChatBotRow } from '../bots/use-start-home-bot-side-chat'
import { homeListStylesSheet } from '../home-list-styles'
import {
  indexText,
  matchIndexed,
  parseBotSearchQuery
} from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

// As many as Feed's Bots section shows; All bots has the rest.
const QUICK_BOTS = 3

/** Feed's +: start a workspace or a bot, or a side chat with one of your bots. */
export function HomeFeedStartSheet(props: {
  visible: boolean
  onClose: () => void
  /** Home's order: needs you first, then latest activity. */
  bots: readonly HomeSideChatBotRow[]
  onNewWorkspace?: () => void
  onNewBot?: () => void
  onStartSideChat: (row: HomeSideChatBotRow) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const [allBots, setAllBots] = useState(false)
  // Every close resets the page, including Feed closing it when the last bot goes.
  if (!props.visible && allBots) {
    setAllBots(false)
  }
  // Back from All bots returns to Start; the drawer's own claim closes it from there.
  useBackClaim(
    allBots
      ? () => {
          setAllBots(false)
          return true
        }
      : null
  )
  const followUp = useBottomDrawerFollowUp(props.onClose)
  // Runs once Start's Modal is gone: iOS won't present New bot's over one still closing.
  const pick = (action: () => void) => () => followUp.closeThen(action)
  const startByKey = (picked: { key: string }) => {
    const row = props.bots.find((bot) => bot.key === picked.key)
    if (row) {
      pick(() => props.onStartSideChat(row))()
    }
  }
  const shown = allBots ? props.bots : props.bots.slice(0, QUICK_BOTS)
  const named = spansComputers(shown) ? new Set(shown.map((row) => row.key)) : undefined
  const starts = feedStartActions(t, props)
  const sideChatWith = t('home.start.sideChatWith', 'Side chat with')
  return (
    // Each level scrolls itself, so All bots' search stays above its list.
    <BottomDrawer visible={props.visible} {...followUp.drawerProps} contentScrollable={false}>
      <PushLevels level={allBots ? 'all' : 'start'} depth={allBots ? 1 : 0} shrink>
        {allBots ? (
          <>
            <View style={styles.header}>
              <SheetHeader
                title={sideChatWith}
                leading={{
                  label: t('common.back', 'Back'),
                  symbol: 'back',
                  onPress: () => setAllBots(false)
                }}
              />
            </View>
            <SideChatBotSearch rows={shown} nameComputer={named} onOpen={startByKey} />
          </>
        ) : (
          <ScrollView
            style={styles.shrink}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.header}>
              <SheetHeader title={t('home.start.title', 'Start')} />
            </View>
            {starts.length > 0 ? (
              <ListGroup>
                {starts.map((start) => (
                  <ListRow
                    key={start.key}
                    title={start.title}
                    leading={<start.icon size={18} color={colors.textSecondary} />}
                    onPress={pick(start.onPress)}
                  />
                ))}
              </ListGroup>
            ) : null}
            <SectionHeader title={sideChatWith} first={starts.length === 0} />
            <View style={homeListStyles.group}>
              <MobileHomeBotRows rows={shown} grouped nameComputer={named} onOpen={startByKey} />
            </View>
            {props.bots.length > QUICK_BOTS ? (
              <View style={homeListStyles.headinglessGroup}>
                <ListGroup>
                  <ListRow
                    title={t('home.start.allBots', 'All bots')}
                    value={String(props.bots.length)}
                    navigates
                    onPress={() => setAllBots(true)}
                  />
                </ListGroup>
              </View>
            ) : null}
          </ScrollView>
        )}
      </PushLevels>
    </BottomDrawer>
  )
}

/** All bots, filtered by name or computer as typed; its query goes when the page does. */
function SideChatBotSearch(props: {
  rows: readonly HomeSideChatBotRow[]
  nameComputer: ReadonlySet<string> | undefined
  onOpen: (row: { key: string }) => void
}) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const searchStyles = useThemedStyles(searchStylesSheet)
  const [query, setQuery] = useState('')
  const list = useRef<ScrollViewInstance>(null)
  // The list's unfiltered height, held while filtering so the sheet doesn't shrink under the user.
  const [listHeight, setListHeight] = useState<number>()
  const indexed = useMemo(
    () =>
      props.rows.map((row) => ({
        row,
        name: indexText(row.title),
        computer: indexText(row.hostLabel)
      })),
    [props.rows]
  )
  const parsed = parseBotSearchQuery(query)
  const matches = parsed
    ? indexed
        .filter((entry) => matchIndexed(entry.name, parsed) || matchIndexed(entry.computer, parsed))
        .map((entry) => entry.row)
    : props.rows
  return (
    <>
      <ScrollView
        ref={list}
        style={searchStyles.list}
        contentContainerStyle={[
          parsed && { minHeight: listHeight },
          matches.length === 0 && searchStyles.noneFrame
        ]}
        // While filtering it only gives way, to the keyboard; it never grows back under the user.
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height
          setListHeight((held) => (parsed && held !== undefined ? Math.min(held, height) : height))
        }}
        bounces={false}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
        showsVerticalScrollIndicator={false}
      >
        {matches.length > 0 ? (
          <View style={homeListStyles.group}>
            <MobileHomeBotRows
              rows={matches}
              grouped
              nameComputer={props.nameComputer}
              onOpen={props.onOpen}
            />
          </View>
        ) : (
          <Text style={searchStyles.none}>{t('home.start.noBots', 'No bots')}</Text>
        )}
      </ScrollView>
      <SearchScroll query={query} list={list} />
      {/* Under the list, in thumb reach; the sheet lifts it over the keyboard. */}
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t('home.start.search', 'Search')}
        style={searchStyles.field}
      />
    </>
  )
}

const styles = StyleSheet.create({
  header: { marginBottom: spacing.xs },
  shrink: { flexShrink: 1, minHeight: 0 }
})

const searchStylesSheet = themedStyleSheet((colors) => ({
  list: { flexShrink: 1, minHeight: 0 },
  field: { marginTop: spacing.md },
  noneFrame: { justifyContent: 'center' },
  none: { ...type.body, color: colors.textMuted, textAlign: 'center', padding: spacing.xl }
}))
