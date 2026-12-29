import { useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import {
  mobileNativeChatComposerSkillStylesSheet,
  type MobileNativeChatComposerFieldProps
} from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerFieldCopy } from './MobileNativeChatComposerFieldCopy'
import {
  composerInputStylesSheet,
  MESSAGE_MAX_HEIGHT,
  MESSAGE_MIN_HEIGHT
} from '../../../../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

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
  mentionBots: _mentionBots,
  imageCount: _imageCount,
  roomMentions: _roomMentions,
  draftScopeKey: _draftScopeKey,
  onUserPress,
  ...props
}: MobileNativeChatComposerFieldProps) {
  const pressHandlers = {
    onTouchStart: () => onUserPress?.(null),
    onKeyPress: (event: { nativeEvent: { key: string } }) => onUserPress?.(event.nativeEvent.key)
  }
  const styles = useThemedStyles(mobileNativeChatComposerSkillStylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  // As on the web, a cap only lowers the field's own.
  const heightCap =
    maxHeight === undefined ? MESSAGE_MAX_HEIGHT : Math.min(maxHeight, MESSAGE_MAX_HEIGHT)
  const cap = maxHeight === undefined ? null : { maxHeight: heightCap }
  const floor =
    minHeight === undefined
      ? null
      : { minHeight: Math.min(Math.max(minHeight, MESSAGE_MIN_HEIGHT), heightCap) }
  const [fieldHeight, setFieldHeight] = useState(0)
  // Keep one tree so a skill or dictation coming and going cannot remount the field and drop focus.
  return (
    <View
      style={frameStyles.frame}
      onLayout={(event) => setFieldHeight(event.nativeEvent.layout.height)}
    >
      {skillToken && !dictationPreview ? (
        <TextInput
          ref={ref}
          style={[composerInputStyles.messageText, floor, cap]}
          placeholder={placeholder}
          {...props}
          {...pressHandlers}
        >
          <Text style={styles.token}>{skillToken}</Text>
          {value.slice(skillToken.length)}
        </TextInput>
      ) : (
        // Stays controlled by the draft while previewing, so typing and selection track it; only its text is hidden.
        <TextInput
          ref={ref}
          value={value}
          style={[
            composerInputStyles.messageText,
            floor,
            cap,
            dictationPreview && frameStyles.hiddenText
          ]}
          placeholder={dictationPreview ? undefined : placeholder}
          {...props}
          {...pressHandlers}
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

const frameStyles = StyleSheet.create({
  frame: {
    width: '100%',
    overflow: 'hidden'
  },
  hiddenText: {
    color: 'transparent'
  }
})
