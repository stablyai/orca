import { useCallback, useRef, useState, type ReactNode, type RefObject } from 'react'
import { View, type HostInstance, type TextInputInstance } from 'react-native'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { readMobileDictationAnchor } from '../../dictation/mobile-dictation-text-insertion'
import { MobileNativeChatComposerMic } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationLeading } from '../../session/native-chat/composer/dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerDictation } from '../../session/native-chat/composer/dictation/use-mobile-native-chat-composer-dictation'
import { useMobileComposerFocus } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatComposerFieldCopy } from '../../session/native-chat/composer/field/MobileNativeChatComposerFieldCopy'
import { useThemedStyles } from '../../theme/themed-styles'
import type { LauncherDictation } from './launcher-dictation'
import { launcherStylesSheet } from './launcher-styles'

/** The task, typed or spoken. While it listens, the row's controls make way for cancel and the meter, as in chat. */
export function LauncherTextField(props: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  onTextChange: (text: string) => void
  placeholder: string
  takesText: boolean
  lines: { min: number; max: number }
  locked: boolean
  dictation: LauncherDictation
  controls: ReactNode
  send: ReactNode
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const { dictation, takesText, locked } = props
  const { mic, draftScope } = dictation
  const value = takesText ? props.text : ''
  const cancelRef = useRef<HostInstance>(null)
  const [caret, setCaret] = useState<{ start: number; end: number } | null>(null)
  const placeCaret = useCallback((at: number) => setCaret({ start: at, end: at }), [])
  const { fieldFocusProps } = useMobileComposerFocus(draftScope)
  const { preview, readSelection } = useMobileNativeChatComposerDictation({
    draftScopeKey: draftScope,
    value,
    insertDictation: dictation.insert,
    placeCaret
  })
  return (
    <MessageBox
      inputRef={props.inputRef}
      value={value}
      onChangeText={(next) => {
        setCaret(null)
        props.onTextChange(next)
      }}
      {...fieldFocusProps}
      // Set only just after dictated words land.
      selection={caret ?? undefined}
      onSelectionChange={(event) => {
        setCaret(null)
        readSelection(readMobileDictationAnchor(event, value))
      }}
      editable={takesText && !locked}
      placeholder={props.placeholder}
      accessibilityLabel={props.placeholder}
      lines={props.lines}
      style={styles.unframed}
      hideText={Boolean(preview)}
      overlay={
        preview
          ? (fieldHeight) => (
              <MobileNativeChatComposerFieldCopy
                value={value}
                skillToken={null}
                dictationPreview={preview}
                fieldHeight={fieldHeight}
                scrollTop={0}
              />
            )
          : undefined
      }
      // One row, so only the agent's name gives way on a narrow phone.
      leading={
        <>
          {dictation.busy || dictation.failed ? (
            <View style={styles.dictating}>
              <MobileNativeChatDictationLeading
                micActive={mic.micActive ?? false}
                micStarting={mic.micStarting}
                micProcessing={mic.micProcessing}
                cancelRef={cancelRef}
              >
                {null}
              </MobileNativeChatDictationLeading>
            </View>
          ) : (
            <View style={styles.controls}>{props.controls}</View>
          )}
          {mic.onMicPress && takesText ? (
            <View style={dictation.failed ? styles.fixed : styles.mic}>
              <MobileNativeChatComposerMic
                {...mic}
                targetScope={draftScope}
                cancelRef={cancelRef}
                disabled={locked}
              />
            </View>
          ) : null}
          {/* A kept recording's Retry takes its place. */}
          {dictation.failed ? null : <View style={styles.send}>{props.send}</View>}
        </>
      }
    />
  )
}
