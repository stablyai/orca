import { memo, useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { IncomingShare } from '../share/incoming-share'
import { dropIncomingShare } from '../share/incoming-share-app-group-files'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { HomeBotRow } from './bots/home-bot-rows'
import { MobileHomeBotRows } from './bots/MobileHomeBotRow'
import { homeListStylesSheet } from './home-list-styles'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// Enough to pick the usual bot without pushing Home's own content off screen; the Bots tab has all.
const BOT_ROWS_SHOWN = 3

/** Home while a share from another app waits: its bots as destinations. Any chat opened from Home
 *  takes the share too, so the line says so; nothing is sent until the user sends it. */
export const MobileHomeShareDestinations = memo(function MobileHomeShareDestinations(props: {
  share: IncomingShare
  botRows: readonly HomeBotRow[]
  onOpenBot: (row: HomeBotRow) => void
  onSeeAllBots: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  // A group room's composer takes no files yet, so only bots are offered.
  const bots = useMemo(() => props.botRows.filter((row) => row.kind === 'bot'), [props.botRows])
  const shown = bots.slice(0, BOT_ROWS_SHOWN)
  const shared = [...props.share.files.map((file) => file.name), props.share.text.split('\n', 1)[0]]
    .filter(Boolean)
    .join(', ')
  return (
    <View style={styles.panel}>
      <MobileHomeSectionHeading
        title={
          bots.length > 0
            ? t('home.share.sendToBot', 'Send to a bot')
            : t('home.share.openChat', 'Open a chat to add this')
        }
        aside={t('home.share.cancel', 'Cancel')}
        onAsidePress={dropIncomingShare}
        first
      />
      <View style={styles.shared}>
        <Text style={styles.sharedName} numberOfLines={1}>
          {shared}
        </Text>
        <Text style={styles.hint}>
          {bots.length > 0
            ? t('home.share.landsUnsent', 'It goes into the chat you pick, unsent. Any chat works.')
            : t('home.share.landsUnsentNoBots', 'It goes into the chat you open, unsent.')}
        </Text>
      </View>
      {shown.length > 0 ? (
        <View style={homeListStyles.group}>
          <MobileHomeBotRows rows={shown} grouped onOpen={props.onOpenBot} />
        </View>
      ) : null}
      {bots.length > BOT_ROWS_SHOWN ? (
        <Text
          accessibilityRole="link"
          style={styles.seeAll}
          onPress={props.onSeeAllBots}
          suppressHighlighting
        >
          {t('home.bots.seeAll', 'See all bots')}
        </Text>
      ) : null}
    </View>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  // A hairline closes the tray, so the tab's own header below reads as the page again.
  panel: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator
  },
  shared: { marginBottom: spacing.sm, paddingHorizontal: spacing.xs, gap: 2 },
  sharedName: { ...type.rowTitle, color: colors.textPrimary, fontWeight: '600' },
  hint: { ...type.footnote, color: colors.textSecondary },
  seeAll: {
    ...type.sectionHeader,
    color: colors.accentBlue,
    alignSelf: 'flex-end',
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xs
  }
}))
