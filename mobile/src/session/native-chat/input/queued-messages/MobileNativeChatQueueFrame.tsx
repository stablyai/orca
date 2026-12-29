import { useContext, type ReactNode } from 'react'
import { View } from 'react-native'
import {
  MobileNativeChatComposerPresenceContext,
  MobileNativeChatQueueAbovePromptContext
} from '../../lower-region/mobile-native-chat-lower-region-context'
import { queuedMessageStylesSheet } from './mobile-native-chat-queued-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

export function MobileNativeChatQueueFrame({
  box = false,
  editing,
  children
}: {
  box?: boolean
  editing: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const composerPresent = useContext(MobileNativeChatComposerPresenceContext)
  // Native keeps the composer mounted (hidden) under a prompt, so presence alone cannot tell.
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  // A full editor, or no composer below, lets the card shrink with the room it has.
  const inline = editing || !composerPresent || abovePrompt
  return (
    <View
      testID={box ? 'queued-box' : undefined}
      style={
        box
          ? [styles.queueBox, inline && styles.inlineBox, abovePrompt && styles.closedBox]
          : [styles.queueList, inline && styles.inlineList, abovePrompt && styles.closedList]
      }
    >
      {children}
    </View>
  )
}
