import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { mobileNativeChatMemberId } from '../viewport/mobile-native-chat-reading-place'
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { Brain } from 'lucide-react-native'
import {
  nativeChatReasoningDisclosureKey,
  nativeChatReasoningHeadline
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { useMobileNativeChatFullMessage } from './MobileNativeChatFullContent'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatLongPressContent } from './MobileNativeChatLongPressContent'
import {
  chatRowType,
  scaledTranscriptGlyphSize,
  stylesSheet
} from '../messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** A grouped thought keeps its own source recovery when its original transcript row is hidden. */
export function MobileNativeChatGroupedThought({
  message,
  ...props
}: Omit<React.ComponentProps<typeof MobileNativeChatReasoningRow>, 'message' | 'markdown'> & {
  message: NativeChatMessage
}): React.JSX.Element {
  const { shown, showFull } = useMobileNativeChatFullMessage(message, props.fontScale)
  return (
    <>
      <MobileNativeChatReasoningRow
        {...props}
        message={shown}
        markdown={deriveNativeChatRowContent(shown.blocks).markdown}
      />
      {showFull}
    </>
  )
}

export function MobileNativeChatReasoningRow({
  t,
  message,
  markdown,
  fontScale,
  live = false,
  expanded: transcriptExpanded = false,
  onToggle,
  onLongPress
}: {
  t: Translate
  message: Pick<NativeChatMessage, 'id' | 'state' | 'completedAt' | 'timestamp'>
  markdown: string
  fontScale: number
  live?: boolean
  // Prefer transcript-held disclosure so recycling a row does not forget it.
  expanded?: boolean
  onToggle?: (key: string) => void
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = onToggle ? transcriptExpanded : localExpanded
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const toggle = () => {
    leaveTail?.(!expanded, live && message.state !== 'completed')
    if (onToggle) {
      onToggle(nativeChatReasoningDisclosureKey(message.id))
    } else {
      setLocalExpanded(!expanded)
    }
  }
  const reasoningHeadline = nativeChatReasoningHeadline(message, { live }, t)
  const label = t('components.native-chat.reasoning', 'Reasoning')
  const headline =
    reasoningHeadline.kind === 'thoughtFor'
      ? t('components.native-chat.thoughtForDuration', 'Thought for {{duration}}', {
          duration: reasoningHeadline.duration
        })
      : reasoningHeadline.kind === 'thought'
        ? t('components.native-chat.thought', 'Thought')
        : label
  const headlineType = chatRowType(fontScale)
  const glyphSize = scaledTranscriptGlyphSize(fontScale)
  return (
    <View testID={mobileNativeChatMemberId(`thought:${message.id}`)}>
      <Pressable
        style={({ pressed }) => [styles.reasoningToggle, pressed && styles.reasoningPressed]}
        onPress={toggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        // Desktop's screen-reader prefix: the headline alone does not say what was thought.
        accessibilityLabel={headline === label ? label : `${label}: ${headline}`}
      >
        <View style={styles.glyphSlot}>
          <Brain
            size={glyphSize}
            color={live ? colors.textSecondary : colors.textMuted}
            strokeWidth={2}
          />
        </View>
        {/* No chevron, as every step row: the turn line's chevron already marks the list as open. */}
        <Text style={[styles.reasoningHeadline, headlineType]} numberOfLines={1}>
          {headline}
        </Text>
      </Pressable>
      {expanded ? (
        <MobileNativeChatReasoningBody
          positionKey={nativeChatReasoningDisclosureKey(message.id)}
          markdown={markdown}
          streaming={live}
          fontScale={fontScale}
          onLongPress={onLongPress}
        />
      ) : null}
    </View>
  )
}

// Cap reasoning height so an open streaming block cannot grow the transcript without bound.
export function MobileNativeChatReasoningBody({
  positionKey,
  markdown,
  streaming = false,
  fontScale,
  onLongPress
}: {
  positionKey: string
  markdown: string
  /** The turn is live, so the text may end mid-path. */
  streaming?: boolean
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const prose = useNativeChatProseText(fontScale)
  return (
    <MobileNativeChatOwnedScrollView
      positionKey={positionKey}
      style={styles.reasoningBody}
      nestedScrollEnabled
    >
      <MobileNativeChatLongPressContent onLongPress={onLongPress} style={styles.reasoning}>
        <MobileNativeChatMarkdown
          content={markdown}
          streaming={streaming}
          rangeSelectable
          {...prose}
          onLongPress={onLongPress}
        />
      </MobileNativeChatLongPressContent>
    </MobileNativeChatOwnedScrollView>
  )
}
