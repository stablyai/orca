import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronRight, MessagesSquare } from 'lucide-react-native'
import type { BotGroupTurn } from '../../../src/shared/bots/bot-group'
import { botGroupExchangeNames } from '../../../src/shared/bots/bot-group-peer-exchange'
import type { BotGroupRoomRow } from '../../../src/shared/bots/bot-group-room-order'
import { formatList } from '../i18n/list-format'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from '../session/native-chat/transcript/messages/mobile-native-chat-activity-join'
import {
  chatRowType,
  scaledTranscriptGlyphSize,
  TRANSCRIPT_CHEVRON_SIZE,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { pressedStyle, spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { MobileBotGroupReaderContext } from './mobile-bot-group-reader-context'

/** How the room draws one of its rows. */
export const MobileBotGroupExchangeRowContext = createContext<(row: BotGroupRoomRow) => ReactNode>(
  () => null
)

/** What members told each other for this turn's answer: one quiet row over it that opens to the
 *  same lines and replies the room showed while they worked. */
export function MobileBotGroupPeerExchange({
  exchange,
  turn,
  fontScale
}: {
  exchange: readonly BotGroupRoomRow[]
  turn: Pick<BotGroupTurn, 'botId'>
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const renderRow = useContext(MobileBotGroupExchangeRowContext)
  const { holdTail } = useContext(MobileBotGroupReaderContext)
  const [open, setOpen] = useState(false)
  // Following the end would scroll the row away as it opens above the answer, or while it is read.
  useLayoutEffect(() => (open ? holdTail() : undefined), [holdTail, open])
  const label = t('bots.groups.exchangeWith', 'Discussion with {{names}}', {
    names: formatList(t, botGroupExchangeNames(exchange, turn.botId), intlLocale, {
      type: 'conjunction'
    })
  })
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={label}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.header, pressed && pressedStyle]}
      >
        <View style={styles.icon}>
          <MessagesSquare size={scaledTranscriptGlyphSize(fontScale)} color={colors.textMuted} />
        </View>
        <Text numberOfLines={2} style={[styles.label, chatRowType(fontScale)]}>
          {label}
        </Text>
        <View style={open ? styles.open : undefined}>
          <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE * fontScale} color={colors.textMuted} />
        </View>
      </Pressable>
      {open ? (
        <View>
          <View pointerEvents="none" style={styles.rail} />
          {exchange.map(renderRow)}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    paddingHorizontal: spacing.lg,
    // A 44 pt target that still lays out on the rows' 32 pt pitch.
    paddingVertical: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP / 2 + spacing.xsm,
    marginVertical: -spacing.xsm,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  icon: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  label: { flex: 1, minWidth: 0, color: colors.textMuted },
  open: { transform: [{ rotate: '90deg' }] },
  rail: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: spacing.sm,
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.textMuted
  }
}))
