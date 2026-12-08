import { useState } from 'react'
import {
  MESSAGE_MAX_HEIGHT,
  MESSAGE_MIN_HEIGHT
} from '../../../../components/composer-input/composer-input-styles'
import { cn, Text, TextInput, View } from '../../../../ui/primitives'
import {
  COMPOSER_SKILL_TOKEN_CLASS,
  type MobileNativeChatComposerFieldProps
} from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerFieldCopy } from './MobileNativeChatComposerFieldCopy'
import { COMPOSER_MESSAGE_TEXT_CLASS } from './mobile-native-chat-composer-styles'

export function MobileNativeChatComposerField({
  value,
  skillToken,
  dictationPreview,
  placeholder,
  ref,
  onKeyboardSubmit: _onKeyboardSubmit,
  onAcceptSuggestion: _onAcceptSuggestion,
  onWebPaste: _onWebPaste,
  minHeight,
  maxHeight,
  ...props
}: MobileNativeChatComposerFieldProps) {
  // As on the web, a cap only lowers the field's own.
  const heightCap =
    maxHeight === undefined ? MESSAGE_MAX_HEIGHT : Math.min(maxHeight, MESSAGE_MAX_HEIGHT)
  const cap = { maxHeight: heightCap }
  const floor =
    minHeight === undefined
      ? null
      : { minHeight: Math.min(Math.max(minHeight, MESSAGE_MIN_HEIGHT), heightCap) }
  const [fieldHeight, setFieldHeight] = useState(0)
  // Keep one tree so a skill or dictation coming and going cannot remount the field and drop focus.
  return (
    <View
      className="w-full overflow-hidden"
      onLayout={(event) => setFieldHeight(event.nativeEvent.layout.height)}
    >
      {skillToken && !dictationPreview ? (
        <TextInput
          ref={ref}
          className={cn(COMPOSER_MESSAGE_TEXT_CLASS, 'text-foreground')}
          style={[floor, cap]}
          placeholder={placeholder}
          {...props}
        >
          <Text className={COMPOSER_SKILL_TOKEN_CLASS}>{skillToken}</Text>
          {value.slice(skillToken.length)}
        </TextInput>
      ) : (
        // Stays controlled by the draft while previewing, so typing and selection track it; only its text is hidden.
        <TextInput
          ref={ref}
          value={value}
          className={cn(
            COMPOSER_MESSAGE_TEXT_CLASS,
            dictationPreview ? 'text-transparent' : 'text-foreground'
          )}
          style={[floor, cap]}
          placeholder={dictationPreview ? undefined : placeholder}
          {...props}
        />
      )}
      {dictationPreview ? (
        <MobileNativeChatComposerFieldCopy
          value={value}
          skillToken={skillToken}
          dictationPreview={dictationPreview}
          fieldHeight={fieldHeight}
          scrollTop={0}
        />
      ) : null}
    </View>
  )
}
