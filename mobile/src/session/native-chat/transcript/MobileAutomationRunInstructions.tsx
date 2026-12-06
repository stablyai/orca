import { useState } from 'react'
import { Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import type { SayAutomationRun } from '../../../../../src/shared/automations/automation-run-row-words'
import { stylesSheet as markdownStylesSheet } from '../../../components/markdown/mobile-markdown-styles'
import { MobileNativeChatMarkdown } from './message-content/MobileNativeChatMarkdown'
import { useMobileNativeChatDisclosure } from './viewport/mobile-native-chat-disclosure-store'
import { paperText, zoomedText } from './messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../theme/themed-styles'

const FOLDED_LINES = 4

/** The automation's saved prompt: four lines, then Show all, as on desktop. */
export function MobileAutomationRunInstructions({
  messageId,
  instructions,
  fontScale,
  say
}: {
  messageId: string
  instructions: string
  fontScale: number
  say: SayAutomationRun
}): React.JSX.Element {
  const markdownStyles = useThemedStyles(markdownStylesSheet)
  const [whole, setWhole] = useMobileNativeChatDisclosure(
    `automation-run-instructions:${messageId}`,
    false
  )
  // The unclamped text's height, measured off-screen: onTextLayout differs per platform and is absent on web.
  const [overflows, setOverflows] = useState(false)
  // The details' size: part of the row, not a chat reply.
  const prose = paperText('caption', fontScale)
  const zoom = zoomedText('caption', fontScale)
  return (
    <View>
      {whole ? (
        <MobileNativeChatMarkdown
          content={instructions}
          rangeSelectable
          textScale={prose.fontSize / markdownStyles.paragraph.fontSize}
        />
      ) : (
        <View>
          <Text variant="caption" numberOfLines={FOLDED_LINES} style={zoom}>
            {instructions}
          </Text>
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            variant="caption"
            className="absolute inset-x-0 opacity-0"
            style={zoom}
            onLayout={(event) =>
              setOverflows(event.nativeEvent.layout.height > FOLDED_LINES * prose.lineHeight + 1)
            }
          >
            {instructions}
          </Text>
        </View>
      )}
      {overflows || whole ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: whole }}
          onPress={() => setWhole(!whole)}
          className="min-h-8 justify-center self-start"
        >
          <Text variant="caption" tone="muted" className="underline" style={zoom}>
            {whole ? say('showLess') : say('showAll')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}
