import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import type { HostInstance, StyleProp, TextInputInstance, ViewStyle } from 'react-native'
import type { AgentJournalFreeTextInput } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import type { MobileDictationDraftWriter } from '../../../../dictation/mobile-dictation-away-insert'
import {
  type MobileDictationAnchor,
  readMobileDictationAnchor
} from '../../../../dictation/mobile-dictation-text-insertion'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  MobileNativeChatComposerMic,
  type MobileNativeChatMicProps
} from '../../composer/dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationLeading } from '../../composer/dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerDictation } from '../../composer/dictation/use-mobile-native-chat-composer-dictation'
import { useMobileComposerFocus } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatComposerFieldCopy } from '../../composer/field/MobileNativeChatComposerFieldCopy'

export type AskDictation = {
  mic: MobileNativeChatMicProps
  /** Scope prefix per ask; each question step registers its own dictation destination under it. */
  scopePrefix: string
  activeQuestionKey: string | null
  captureAway?: (
    question: string,
    anchor: MobileDictationAnchor | null,
    typed: string
  ) => MobileDictationDraftWriter
  disabled?: boolean
}

function onOneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]/g, ' ')
}

export function isAskMicLive(dictation: AskDictation | null | undefined): boolean {
  return Boolean(
    dictation?.mic.micActive || dictation?.mic.micStarting || dictation?.mic.micProcessing
  )
}

export function AskOtherInput({
  inputRef,
  style,
  value,
  index,
  questionKey,
  freeTextInput,
  answerLines,
  autoFocus,
  submitting,
  attachButton,
  dictation,
  onFocus,
  onSubmitEditing,
  stripEdit,
  setOther,
  setOtherByKey
}: {
  inputRef: RefObject<TextInputInstance | null>
  style: StyleProp<ViewStyle>
  value: string
  index: number
  questionKey: string
  freeTextInput: AgentJournalFreeTextInput | undefined
  answerLines: { min: number; max: number } | undefined
  autoFocus: boolean
  submitting: boolean
  attachButton: ReactNode | null
  dictation: AskDictation | null
  onFocus: () => void
  onSubmitEditing: () => void
  stripEdit: (before: string, after: string) => string
  setOther: (
    qi: number,
    next: string | ((current: string) => string),
    draftOnly?: boolean
  ) => boolean
  setOtherByKey: (key: string, next: (current: string) => string) => boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const singleLine = freeTextInput !== undefined && freeTextInput.multiline !== true
  const cancelRef = useRef<HostInstance>(null)
  const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number } | null>(
    null
  )
  const setOtherByKeyRef = useRef(setOtherByKey)
  const stripEditRef = useRef(stripEdit)
  useLayoutEffect(() => {
    setOtherByKeyRef.current = setOtherByKey
    stripEditRef.current = stripEdit
  })

  const scope = dictation ? `${dictation.scopePrefix}:${questionKey}` : null
  const { fieldFocusProps } = useMobileComposerFocus(scope)
  const placeCaret = useCallback((at: number) => setPendingSelection({ start: at, end: at }), [])
  const insertDictation = useCallback(
    (insert: (draft: string) => string) =>
      setOtherByKeyRef.current(questionKey, (draft) => {
        const inserted = insert(draft)
        const normalized = singleLine ? onOneLine(inserted) : inserted
        return stripEditRef.current(draft, normalized)
      }),
    [questionKey, singleLine]
  )
  const captureAway = dictation?.captureAway
  const { preview, readSelection } = useMobileNativeChatComposerDictation({
    draftScopeKey: scope,
    value,
    insertDictation,
    captureAway: captureAway
      ? (anchor) => {
          const writer = captureAway(questionKey, anchor, value)
          return singleLine
            ? { ...writer, insert: (text) => writer.insert(onOneLine(text)) }
            : writer
        }
      : undefined,
    placeCaret
  })

  const mic = dictation?.mic
  const micActive = mic?.micActive ?? false
  const dictationFailed = useContext(MobileDictationLiveContext)?.failureReason != null
  // While idle with no attach button, place the mic inline beside the field to avoid an empty bottom row.
  const showDictationBar =
    Boolean(mic?.onMicPress) &&
    (micActive || Boolean(mic?.micStarting || mic?.micProcessing) || dictationFailed)
  const inlineMic = Boolean(mic?.onMicPress) && !showDictationBar && attachButton === null
  return (
    <MessageBox
      inputRef={inputRef}
      inline={inlineMic}
      onFocus={() => {
        fieldFocusProps.onFocus()
        onFocus()
      }}
      onBlur={fieldFocusProps.onBlur}
      style={style}
      value={value}
      selection={pendingSelection ?? undefined}
      onSelectionChange={(event) => {
        setPendingSelection(null)
        readSelection(readMobileDictationAnchor(event, value))
      }}
      onChangeText={(next) => {
        setPendingSelection(null)
        setOther(index, stripEdit(value, next))
      }}
      placeholder={
        freeTextInput?.placeholder ?? t('chat.ask.answerPlaceholder', 'Type your answer')
      }
      // A declared input (Pi's `input`) is one line unless it asks for more, as on desktop.
      multiline={freeTextInput ? freeTextInput.multiline === true : true}
      lines={answerLines}
      onSubmitEditing={onSubmitEditing}
      autoFocus={autoFocus}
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
      leading={
        showDictationBar && mic?.onMicPress ? (
          <MobileNativeChatDictationLeading
            micActive={micActive}
            micStarting={mic.micStarting}
            micProcessing={mic.micProcessing}
            cancelRef={cancelRef}
          >
            {attachButton}
          </MobileNativeChatDictationLeading>
        ) : (
          (attachButton ?? undefined)
        )
      }
      trailing={
        mic?.onMicPress ? (
          <MobileNativeChatComposerMic
            {...mic}
            targetScope={scope}
            cancelRef={cancelRef}
            disabled={submitting || dictation?.disabled === true}
          />
        ) : undefined
      }
    />
  )
}
