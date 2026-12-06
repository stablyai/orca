import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { mobileNativeChatMemberId } from '../viewport/mobile-native-chat-reading-place'
import { useState } from 'react'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { Brain, ChevronRight } from 'lucide-react-native'
import {
  nativeChatReasoningDisclosureKey,
  nativeChatReasoningHeadline,
  nativeChatReasoningHeadlineText
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { useMobileNativeChatFullMessage } from './MobileNativeChatFullContent'
import { MobileNativeChatMarkdown } from './MobileNativeChatMarkdown'
import { MobileNativeChatLongPressContent } from './MobileNativeChatLongPressContent'
import { transcriptPressed } from '../messages/mobile-native-chat-message-styles'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'

const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
// Reasoning scrolls in place past this height.
const BODY_MAX = { maxHeight: 240 } as const

/** A grouped thought keeps its own source recovery when its original transcript row is hidden. */
export function MobileNativeChatGroupedThought({
  message,
  ...props
}: Omit<React.ComponentProps<typeof MobileNativeChatReasoningRow>, 'message' | 'markdown'> & {
  message: NativeChatMessage
}): React.JSX.Element {
  const { shown, showFull } = useMobileNativeChatFullMessage(message)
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
  message,
  markdown,
  fontScale,
  live = false,
  expanded: transcriptExpanded = false,
  onToggle,
  onLongPress
}: {
  message: Pick<NativeChatMessage, 'id' | 'state' | 'completedAt' | 'timestamp'>
  markdown: string
  fontScale: number
  live?: boolean
  // Prefer transcript-held disclosure so recycling a row does not forget it.
  expanded?: boolean
  onToggle?: (key: string) => void
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = onToggle ? transcriptExpanded : localExpanded
  const toggle = () =>
    onToggle ? onToggle(nativeChatReasoningDisclosureKey(message.id)) : setLocalExpanded(!expanded)
  const headline = nativeChatReasoningHeadlineText(nativeChatReasoningHeadline(message, { live }))
  const label = nativeChatReasoningHeadlineText({ kind: 'reasoning' })
  return (
    <View testID={mobileNativeChatMemberId(`thought:${message.id}`)}>
      <Pressable
        // Exactly 32 pt: inside a tool run it sits flush against other lines, so a padded target would
        // take their taps.
        className="min-h-8 flex-row items-center gap-2"
        style={({ pressed }) => pressed && transcriptPressed}
        onPress={toggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        // Desktop's screen-reader prefix: the headline alone does not say what was thought.
        accessibilityLabel={headline === label ? label : `${label}: ${headline}`}
      >
        <View className="w-6 items-center justify-center">
          <Icon icon={Brain} size={16} color={colors.mutedForeground} />
        </View>
        <Text variant="footnote" tone="muted" className="shrink" numberOfLines={1}>
          {headline}
        </Text>
        <View style={expanded ? CARET_OPEN : undefined}>
          <Icon icon={ChevronRight} size={16} color={colors.mutedForeground} />
        </View>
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
  const prose = useNativeChatProseText(fontScale)
  return (
    <MobileNativeChatOwnedScrollView positionKey={positionKey} style={BODY_MAX} nestedScrollEnabled>
      {/* Starts under the headline, on the glyph lines' text column. */}
      <MobileNativeChatLongPressContent onLongPress={onLongPress} className="pl-8">
        <MobileNativeChatMarkdown
          content={markdown}
          tone="muted"
          streaming={streaming}
          rangeSelectable
          {...prose}
          onLongPress={onLongPress}
        />
      </MobileNativeChatLongPressContent>
    </MobileNativeChatOwnedScrollView>
  )
}
