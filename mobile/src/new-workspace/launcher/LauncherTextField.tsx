import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { View, type HostInstance, type TextInputInstance } from 'react-native'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { readMobileDictationAnchor } from '../../dictation/mobile-dictation-text-insertion'
import { useTextInputScrollEdges } from '../../platform/text-input/text-input-scroll-edges'
import {
  mobileNativeChatComposerPasteHandler,
  type MobilePastedImages
} from '../../session/native-chat/composer/attachments/mobile-native-chat-composer-paste'
import { MobileNativeChatComposerMic } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationLeading } from '../../session/native-chat/composer/dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerDictation } from '../../session/native-chat/composer/dictation/use-mobile-native-chat-composer-dictation'
import { useMobileComposerFocus } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatComposerFieldCopy } from '../../session/native-chat/composer/field/MobileNativeChatComposerFieldCopy'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { LauncherDictation } from './launcher-dictation'
import { launcherStylesSheet } from './launcher-styles'

/** The task, typed or spoken. While it listens, the row's controls make way for cancel and the meter, as in chat. */
export function LauncherTextField(props: {
  inputRef: RefObject<TextInputInstance | null>
  text: string
  onTextChange: (text: string) => void
  onPasteImages?: (paste: MobilePastedImages) => void
  placeholder: string
  takesText: boolean
  lines: { min: number; max: number }
  locked: boolean
  waitingForProjects: boolean
  dictation: LauncherDictation
  controls: ReactNode
  send: ReactNode
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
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
  const showsMic =
    dictation.busy ||
    dictation.failed ||
    (!props.waitingForProjects && Boolean(mic.onMicPress) && takesText)
  const { edges, onScroll } = useTextInputScrollEdges(props.inputRef, value)
  const paste = useEffectEvent(
    mobileNativeChatComposerPasteHandler({
      disabled: !takesText || locked,
      onPasteImages: props.onPasteImages,
      onAttachPastedText: undefined
    })
  )
  const { inputRef } = props
  useEffect(() => {
    // React Native Web's TextInput doesn't forward paste events.
    const field: unknown = inputRef.current
    if (typeof HTMLTextAreaElement === 'undefined' || !(field instanceof HTMLTextAreaElement)) {
      return
    }
    field.addEventListener('paste', paste)
    return () => field.removeEventListener('paste', paste)
  }, [inputRef])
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
      large
      onScroll={onScroll}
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
                large
              />
            )
          : edges.above || edges.below
            ? () => (
                <>
                  {edges.above ? (
                    <MobileEdgeFade edge="top" color={colors.answerCardSurface} />
                  ) : null}
                  {edges.below ? (
                    <MobileEdgeFade edge="bottom" color={colors.answerCardSurface} />
                  ) : null}
                </>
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
          {showsMic ? (
            <View style={dictation.failed ? styles.fixed : styles.mic}>
              <MobileNativeChatComposerMic
                {...mic}
                targetScope={draftScope}
                cancelRef={cancelRef}
                disabled={locked}
                prominent
              />
            </View>
          ) : null}
          {/* A kept recording's Retry takes its place. */}
          {dictation.failed ? null : (
            <ReadFirst inBox style={showsMic ? styles.sendBesideMic : styles.fixed}>
              {props.send}
            </ReadFirst>
          )}
        </>
      }
    />
  )
}
