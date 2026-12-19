import { feedStartActions } from './feed-start-actions'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { BottomDrawer, PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeBotRows, spansComputers } from '../bots/MobileHomeBotRow'
import type { HomeSideChatBotRow } from '../bots/use-start-home-bot-side-chat'
import { homeListStylesSheet } from '../home-list-styles'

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
    <BottomDrawer visible={props.visible} {...followUp.drawerProps}>
      <PushLevels level={allBots ? 'all' : 'start'} depth={allBots ? 1 : 0}>
        {allBots ? (
          <>
            <View style={styles.header}>
              <SheetHeader
                title={sideChatWith}
                leading={{ label: t('common.back', 'Back'), onPress: () => setAllBots(false) }}
              />
            </View>
            <View style={homeListStyles.group}>
              <MobileHomeBotRows
                rows={shown}
                grouped
                nameComputer={named}
                settings={false}
                onOpen={startByKey}
              />
            </View>
          </>
        ) : (
          <>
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
              <MobileHomeBotRows
                rows={shown}
                grouped
                nameComputer={named}
                settings={false}
                onOpen={startByKey}
              />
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
          </>
        )}
      </PushLevels>
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
