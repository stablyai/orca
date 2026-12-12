import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import type { HostInstance, StyleProp, TextInputInstance, ViewStyle } from 'react-native'
import type { AgentJournalFreeTextInput } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import { readMobileDictationAnchor } from '../../../../dictation/mobile-dictation-text-insertion'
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
  disabled?: boolean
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
  questionKeys,
  freeTextInputs,
  answerLines,
  autoFocus,
  submitting,
  attachButton,
  dictation,
  onFocus,
  onSubmitEditing,
  stripEdit,
  setOther
}: {
  inputRef: RefObject<TextInputInstance | null>
  style: StyleProp<ViewStyle>
  value: string
  index: number
  questionKeys: readonly string[] | undefined
  freeTextInputs: readonly (AgentJournalFreeTextInput | undefined)[] | undefined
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
}): React.JSX.Element {
  const t = useMobileTranslation()
  const questionKey = questionKeys?.[index] ?? String(index)
  const freeTextInput = freeTextInputs?.[index]
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const cancelRef = useRef<HostInstance>(null)
  const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number } | null>(
    null
  )
  const questionKeysRef = useRef(questionKeys)
  const setOtherRef = useRef(setOther)
  const stripEditRef = useRef(stripEdit)
  const freeTextInputsRef = useRef(freeTextInputs)
  useLayoutEffect(() => {
    questionKeysRef.current = questionKeys
    setOtherRef.current = setOther
    stripEditRef.current = stripEdit
    freeTextInputsRef.current = freeTextInputs
  })

  const scope = dictation ? `${dictation.scopePrefix}:${questionKey}` : null
  const { fieldFocusProps } = useMobileComposerFocus(scope)
  const placeCaret = useCallback((at: number) => setPendingSelection({ start: at, end: at }), [])
  const insertDictation = useCallback(
    (insert: (draft: string) => string) => {
      const keys = questionKeysRef.current
      const targetIndex = keys ? keys.indexOf(questionKey) : Number(questionKey)
      if (targetIndex < 0 || Number.isNaN(targetIndex)) {
        return false
      }
      const singleLine =
        freeTextInputsRef.current?.[targetIndex] !== undefined &&
        freeTextInputsRef.current[targetIndex]!.multiline !== true
      return setOtherRef.current(
        targetIndex,
        (draft) => {
          const inserted = insert(draft)
          const normalized = singleLine ? inserted.replace(/[\r\n\u2028\u2029]/g, ' ') : inserted
          return stripEditRef.current(draft, normalized)
        },
        !mountedRef.current
      )
    },
    [questionKey]
  )
  const { preview, readSelection } = useMobileNativeChatComposerDictation({
    draftScopeKey: scope,
    value,
    insertDictation,
    placeCaret
  })

  const mic = dictation?.mic
  const micActive = mic?.micActive ?? false
  return (
    <MessageBox
      inputRef={inputRef}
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
        mic?.onMicPress ? (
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
