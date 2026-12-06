import type { RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { CornerDownRight } from 'lucide-react-native'
import type { AgentSessionPromptSuggestion } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import { quoteTabStylesSheet } from '../quotes/MobileNativeChatQuoteTab'
import { useMobileNativeChatSuggestionKey } from './use-mobile-native-chat-suggestion-key'

type Props = {
  /** The host's suggestion for this chat, already withheld while a turn runs or a send is out. */
  offer: AgentSessionPromptSuggestion | null | undefined
  /** The composer's own rule: an empty draft that could be sent, nothing attached, picked or edited. */
  idle: boolean
  getComposerEditGeneration: () => number
  fieldRef: RefObject<TextInputInstance | null>
  onChangeText: (text: string) => void
  placeCaret: (caret: number) => void
}

/** The agent's suggested next prompt on the empty composer's top edge. A tap (or Tab on a hardware
 *  keyboard) puts it in the draft to edit; only Send sends it. */
export function MobileNativeChatPromptSuggestionTab({ offer, idle, ...draft }: Props) {
  const suggestion = idle && offer?.text ? offer : null
  // A new suggestion is a new tab, so a press begun on one never lands on the next.
  return suggestion ? (
    <SuggestionTab key={suggestion.id} suggestion={suggestion} {...draft} />
  ) : null
}

function SuggestionTab({
  suggestion,
  getComposerEditGeneration,
  fieldRef,
  onChangeText,
  placeCaret
}: Omit<Props, 'offer' | 'idle'> & { suggestion: AgentSessionPromptSuggestion }) {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(quoteTabStylesSheet)
  const t = useMobileTranslation()
  // The draft this tab was drawn over; any edit since (a keystroke not yet rendered) refuses it.
  const drawnOver = getComposerEditGeneration()
  const accept = (): boolean => {
    if (getComposerEditGeneration() !== drawnOver) {
      return false
    }
    onChangeText(suggestion.text)
    placeCaret(suggestion.text.length)
    // In the tap itself: iOS opens the keyboard only for a focus the gesture made.
    fieldRef.current?.focus()
    return true
  }
  useMobileNativeChatSuggestionKey(fieldRef, accept)
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="prompt-suggestion-tab"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.promptSuggestion.label', 'Suggested prompt: {{text}}', {
          text: suggestion.text
        })}
        accessibilityHint={t(
          'chat.promptSuggestion.hint',
          'Puts it in your message so you can edit it before sending'
        )}
        style={({ pressed }) => [styles.line, pressed && styles.pressed]}
        onPress={accept}
      >
        <CornerDownRight size={14} color={colors.textMuted} strokeWidth={2} />
        <Text style={styles.text} numberOfLines={1} ellipsizeMode="tail">
          {suggestion.text.replace(/\s+/g, ' ')}
        </Text>
      </Pressable>
    </View>
  )
}
