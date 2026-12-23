import { createContext, useContext, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight, MessagesSquare } from 'lucide-react-native'
import type { BotGroupTurn } from '../../../src/shared/bots/bot-group'
import { botGroupExchangeNames } from '../../../src/shared/bots/bot-group-peer-exchange'
import type { BotGroupRoomRow } from '../../../src/shared/bots/bot-group-room-order'
import { formatList } from '../i18n/list-format'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { stylesSheet as foldStylesSheet } from '../session/native-chat/transcript/messages/MobileBotUpdateGroupRow'
import {
  chatRowType,
  scaledTranscriptGlyphSize,
  TRANSCRIPT_CHEVRON_SIZE
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { pressedStyle } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../theme/themed-styles'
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
  const styles = useThemedStyles(foldStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const renderRow = useContext(MobileBotGroupExchangeRowContext)
  const { leaveTail } = useContext(MobileBotGroupReaderContext)
  const [open, setOpen] = useState(false)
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
        onPress={() => {
          // Following the end would scroll the row away as it opens above the answer.
          if (!open) {
            leaveTail()
          }
          setOpen(!open)
        }}
        style={({ pressed }) => [styles.header, pressed && pressedStyle]}
      >
        <View style={styles.icon}>
          <MessagesSquare size={scaledTranscriptGlyphSize(fontScale)} color={colors.textMuted} />
        </View>
        <Text numberOfLines={2} style={[styles.preview, chatRowType(fontScale)]}>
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
