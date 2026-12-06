import { useState } from 'react'
import { cn, Text, View } from '../../../../ui/primitives'
import {
  COMPOSER_DICTATION_PREVIEW_CLASS,
  COMPOSER_SKILL_TOKEN_CLASS,
  type MobileNativeChatComposerFieldProps
} from './mobile-native-chat-composer-field-skill'
import { COMPOSER_MESSAGE_TEXT_CLASS } from './mobile-native-chat-composer-styles'

function TokenText({ text, skillToken }: { text: string; skillToken: string | null }) {
  if (!skillToken || !text.startsWith(skillToken)) {
    return text
  }
  return (
    <>
      <Text className={COMPOSER_SKILL_TOKEN_CLASS}>{skillToken}</Text>
      {text.slice(skillToken.length)}
    </>
  )
}

// A styled copy drawn over the field while the field's own text is hidden.
// Dictation never writes the field: that would end the keyboard's own dictation or IME input.
export function MobileNativeChatComposerFieldCopy({
  value,
  skillToken,
  dictationPreview,
  fieldHeight,
  scrollTop
}: Pick<MobileNativeChatComposerFieldProps, 'value' | 'skillToken' | 'dictationPreview'> & {
  fieldHeight: number
  scrollTop: number
}) {
  const [heardEnd, setHeardEnd] = useState(0)
  // While dictating, the line holding the newest word sits at the field's bottom, whatever the draft holds after it.
  const shift = dictationPreview ? Math.min(0, fieldHeight - heardEnd) : -scrollTop
  // The copy grows past the field's height cap so it can be shifted; the frame clips it.
  return (
    <View pointerEvents="none" aria-hidden className="absolute inset-0">
      <Text
        className={cn(COMPOSER_MESSAGE_TEXT_CLASS, 'text-foreground')}
        style={{ transform: [{ translateY: shift }] }}
      >
        {dictationPreview ? (
          <>
            <TokenText text={dictationPreview.before} skillToken={skillToken} />
            <Text className={COMPOSER_DICTATION_PREVIEW_CLASS}>{dictationPreview.text}</Text>
            {dictationPreview.after}
          </>
        ) : (
          <TokenText text={value} skillToken={skillToken} />
        )}
      </Text>
      {dictationPreview ? (
        <Text
          className={cn(
            COMPOSER_MESSAGE_TEXT_CLASS,
            'absolute top-0 right-0 left-0 text-foreground opacity-0'
          )}
          onLayout={(event) => setHeardEnd(event.nativeEvent.layout.height)}
        >
          {dictationPreview.before}
          {dictationPreview.text}
        </Text>
      ) : null}
    </View>
  )
}
