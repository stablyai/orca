import { useContext, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { MobileNativeChatResponseActions } from '../message-actions/MobileNativeChatResponseActions'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatDisplayCopyText } from './mobile-native-chat-display-copy'
import { stylesSheet } from './mobile-native-chat-message-styles'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { MobileNativeChatMessageTime } from './MobileNativeChatMessageTime'
import { MobileNativeChatTurnEffects } from './MobileNativeChatTurnEffects'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { ArrivalFade } from '../../../../components/motion/ArrivalFade'

/** A settled reply's copy and ⋯ (its time, fork and the rest); your own message and interim or live
 *  replies show nothing (long-press opens their menu), and screen readers get a "More actions" button. */
export function MobileNativeChatMessageMeta({
  message,
  rewindable,
  screenReaderOnly = false,
  effects,
  fontScale = 1
}: {
  message: NativeChatMessage
  rewindable?: true
  screenReaderOnly?: boolean
  /** What the turn changed on the side, at the row's end. */
  effects?: readonly NativeChatMessage[]
  fontScale?: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const botReply = useMobileNativeChatBotAnswers()
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  // A reply mounted while still streaming fades its actions in when the turn settles; the list slides
  // the rows for their height. History, interim replies and rooms mount settled: no wrapper.
  const [drawnLive] = useState(screenReaderOnly && message.state === 'running')
  const content = deriveNativeChatRowContent(message.blocks)
  if (message.role !== 'user' && !content.hasText && !content.hasImages) {
    // A row of tool work alone says nothing to act on; an image or visual reply still has ⋯.
    return null
  }
  // Nothing shows under your own message; long-press opens its actions sheet. Screen readers get this
  // invisible "More actions" button after the bubble instead, since grouping the bubble into one element
  // would hide its own controls (an attached image's button) from them.
  const moreActions = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('chat.message.moreActions', 'More actions')}
      onPress={() => openActions(message, 'press', rewindable ? { rewindable } : undefined)}
      style={styles.screenReaderOnly}
    />
  )
  if (message.role === 'user' || (screenReaderOnly && !drawnLive)) {
    return moreActions
  }
  const actions = (
    <View style={styles.metaActions}>
      {botReply ? (
        <MobileNativeChatMessageTime timestamp={message.timestamp} fontScale={fontScale} />
      ) : null}
      <MobileNativeChatResponseActions
        message={message}
        copyText={mobileNativeChatDisplayCopyText(
          message,
          t('bots.chat.nothingToReport', 'Nothing to report')
        )}
      />
      {effects ? <MobileNativeChatTurnEffects effects={effects} fontScale={fontScale} /> : null}
    </View>
  )
  if (!drawnLive) {
    return actions
  }
  return (
    <>
      {screenReaderOnly ? moreActions : null}
      {screenReaderOnly ? null : <ArrivalFade animate>{actions}</ArrivalFade>}
    </>
  )
}
