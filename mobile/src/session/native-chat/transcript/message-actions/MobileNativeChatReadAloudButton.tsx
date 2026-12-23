import { useContext, useMemo } from 'react'
import { Pressable } from 'react-native'
import { Square, Volume2 } from 'lucide-react-native'
import { mobileMarkdownSpokenText } from '../../../../components/markdown/parsing/mobile-markdown-spoken-text'
import { MobileDictationHostContext } from '../../../../dictation/mobile-dictation-host-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useReadAloudEngine } from '../../../../platform/read-aloud/read-aloud'
import {
  toggleReadAloud,
  useReadAloudSpeaking
} from '../../../../platform/read-aloud/read-aloud-turn'
import { colors, radii } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { useMobileColorScheme } from '../../../../theme/use-mobile-color-scheme'

/** Reads a reply aloud with the phone's voice; tapped again, or on another reply, it stops. */
export function MobileNativeChatReadAloudButton({
  messageId,
  markdown
}: {
  messageId: string
  markdown: string
}): React.JSX.Element | null {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const engine = useReadAloudEngine()
  const dictationHost = useContext(MobileDictationHostContext)
  const speaking = useReadAloudSpeaking(messageId)
  // Parsed only where the phone can speak, so chats without a voice never pay for it.
  const spokenText = useMemo(
    () => (engine.available ? mobileMarkdownSpokenText(markdown) : ''),
    [engine.available, markdown]
  )
  // Nothing to speak (no voice, or a reply that is only code); Stop stays while one plays, even if its voice is gone.
  if (!speaking && !spokenText) {
    return null
  }
  const Icon = speaking ? Square : Volume2
  return (
    <Pressable
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={
        speaking
          ? t('chat.message.stopReadingAloud', 'Stop reading aloud')
          : t('chat.message.readAloud', 'Read aloud')
      }
      accessibilityState={{ selected: speaking }}
      onPress={() => {
        toggleReadAloud(engine, messageId, speaking ? '' : spokenText)
        // Typed dictation keeps its words and closes the mic before the voice plays into it.
        const dictation = dictationHost?.getDictation()
        if (!speaking && (dictation?.isStarting || dictation?.isRecording)) {
          dictationHost?.stop()
        }
      }}
    >
      <Icon size={14} color={speaking ? colors.textPrimary : colors.textMuted} />
    </Pressable>
  )
}

const styles = themedStyleSheet(() => ({
  button: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  pressed: { backgroundColor: colors.bgRaised }
}))
