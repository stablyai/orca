import { useMobileNativeChatComposerAllocation } from './MobileNativeChatComposerAllocation'
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputInstance
} from 'react-native'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { useTextInputContentHeight } from '../../../../platform/text-input/text-input-content-height'
import { fitTextInputHeight } from '../../../../platform/text-input/text-input-fit-height'
import { useTextInputSelectionReveal } from '../../../../platform/text-input/text-input-selection-reveal.web'
import {
  composerInputStylesSheet,
  MESSAGE_MIN_HEIGHT
} from '../../../../components/composer-input/composer-input-styles'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerFieldCopy } from './MobileNativeChatComposerFieldCopy'
import { mobileNativeChatComposerFieldKeyAction } from './mobile-native-chat-composer-field-key'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

// Share of the space above the keyboard the field may grow into before it scrolls.
const MAX_HEIGHT_SHARE = 0.35

// Textareas cannot style tokens: hide their text under a styled copy while preserving the caret. RN types omit caretColor.
function clearText(colors: MobilePalette) {
  return { field: { color: 'transparent', caretColor: colors.textPrimary } }
}

function scrollTopOf(event: unknown): number {
  const target =
    typeof event === 'object' && event !== null && 'currentTarget' in event
      ? event.currentTarget
      : null
  return typeof target === 'object' &&
    target !== null &&
    'scrollTop' in target &&
    typeof target.scrollTop === 'number'
    ? target.scrollTop
    : 0
}

function imeComposedSegment(base: string, settled: string): string {
  const limit = Math.min(base.length, settled.length)
  let prefix = 0
  while (prefix < limit && base[prefix] === settled[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < limit - prefix &&
    base[base.length - 1 - suffix] === settled[settled.length - 1 - suffix]
  ) {
    suffix += 1
  }
  return settled.slice(prefix, settled.length - suffix)
}

export function MobileNativeChatComposerField({
  value,
  skillToken,
  scopeKey,
  fieldHandleRef,
  dictationPreview,
  placeholder,
  ref,
  selection,
  onChange,
  onChangeText,
  defaultValue: _defaultValue,
  onKeyboardSubmit,
  onAcceptSuggestion,
  onKeyPress,
  onWebPaste,
  minHeight,
  maxHeight,
  ...props
}: MobileNativeChatComposerFieldProps) {
  const colors = useMobileColors()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const allocation = useMobileNativeChatComposerAllocation()
  const [scrollTop, setScrollTop] = useState(0)
  const [fieldHeight, setFieldHeight] = useState(0)
  const [initialValue] = useState(value)
  const [, setSyncTick] = useState(0)
  const ownRef = useRef<TextInputInstance>(null)
  const input = ref ?? ownRef
  useTextInputSelectionReveal(input)
  const paste = useEffectEvent((event: ClipboardEvent) => onWebPaste?.(event))
  // react-native-web forwards no paste prop; its TextInput ref is the textarea itself.
  useEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLElement)) {
      return
    }
    const listener = (event: ClipboardEvent) => paste(event)
    field.addEventListener('paste', listener)
    return () => field.removeEventListener('paste', listener)
  }, [input])
  // The text of the open composition, which the key handler cannot read from the field.
  const composingText = useRef('')
  const isComposing = useRef(false)
  const compositionBase = useRef('')
  const droppedDraftClear = useRef(false)
  const sentShown = useRef<string | null>(null)
  const lastScopeKey = useRef(scopeKey)
  const lastSyncedValue = useRef(value)
  const lastReportedValue = useRef(value)
  useImperativeHandle(
    fieldHandleRef,
    () => ({
      readLiveValue: () => {
        const field: unknown = input.current
        return field instanceof HTMLTextAreaElement && !field.readOnly ? field.value : null
      },
      markSent: (shown: string) => {
        sentShown.current = shown
        lastReportedValue.current = shown
        // Ensure post-send sync runs even if the draft was empty before and clears back to empty before render.
        setSyncTick((tick) => tick + 1)
      }
    }),
    [input]
  )
  const settleComposition = useEffectEvent((field: HTMLTextAreaElement) => {
    composingText.current = ''
    isComposing.current = false
    const currentField: unknown = input.current
    if (currentField !== field || field.readOnly) {
      droppedDraftClear.current = false
      sentShown.current = null
      return
    }
    if (droppedDraftClear.current) {
      droppedDraftClear.current = false
      sentShown.current = null
      const kept = imeComposedSegment(compositionBase.current, field.value)
      if (field.value !== kept) {
        field.value = kept
      }
      lastSyncedValue.current = value
      lastReportedValue.current = kept
      if (kept !== value) {
        onChangeText?.(kept)
      }
      return
    }
    sentShown.current = null
    if (field.value !== value) {
      if (field.value !== lastReportedValue.current) {
        const before = lastReportedValue.current
        // Reconcile a DOM-only IME commit or blur through the same change handler as typing.
        field.dispatchEvent(new Event('input', { bubbles: true }))
        // Fallback when React's _valueTracker already matches field.value and swallows the synthetic input.
        if (lastReportedValue.current === before && field.value !== value) {
          lastReportedValue.current = field.value
          onChangeText?.(field.value)
        }
      } else {
        setSyncTick((tick) => tick + 1)
      }
    }
  })
  const startComposition = useEffectEvent((field: HTMLTextAreaElement) => {
    if (isComposing.current) {
      settleComposition(field)
    }
    composingText.current = ''
    compositionBase.current = field.value
    isComposing.current = true
  })
  useEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    const start = () => startComposition(field)
    const update = (event: CompositionEvent) => {
      composingText.current = event.data
      isComposing.current = true
    }
    const finish = () => settleComposition(field)
    field.addEventListener('compositionstart', start)
    field.addEventListener('compositionupdate', update)
    field.addEventListener('compositionend', finish)
    field.addEventListener('blur', finish)
    return () => {
      field.removeEventListener('compositionstart', start)
      field.removeEventListener('compositionupdate', update)
      field.removeEventListener('compositionend', finish)
      field.removeEventListener('blur', finish)
    }
  }, [input])
  useLayoutEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    const scopeChanged = scopeKey !== lastScopeKey.current
    if (scopeChanged) {
      lastScopeKey.current = scopeKey
      composingText.current = ''
      isComposing.current = false
      compositionBase.current = ''
      droppedDraftClear.current = false
      sentShown.current = null
    }
    const valueChanged = value !== lastSyncedValue.current
    const rejectedEdit = value !== lastReportedValue.current
    if (isComposing.current) {
      // Browser owns the DOM during IME composition; only a clear matching the sent text clears immediately.
      if (value === '' && field.value !== '') {
        if (sentShown.current !== null && field.value === sentShown.current) {
          sentShown.current = null
          isComposing.current = false
          composingText.current = ''
          droppedDraftClear.current = false
          field.value = ''
          lastSyncedValue.current = ''
          lastReportedValue.current = ''
        } else {
          if (sentShown.current !== null) {
            compositionBase.current = sentShown.current
            sentShown.current = null
          }
          droppedDraftClear.current = true
        }
      } else if (value !== '' && droppedDraftClear.current) {
        // A restored non-empty draft (e.g. rejected send) supersedes the deferred clear.
        droppedDraftClear.current = false
        lastReportedValue.current = value
      }
      return
    }
    droppedDraftClear.current = false
    if (value !== '') {
      sentShown.current = null
    }
    if (
      field.value !== value &&
      (scopeChanged || valueChanged || rejectedEdit || sentShown.current !== null)
    ) {
      field.value = value
    }
    if (value === '') {
      sentShown.current = null
    }
    lastSyncedValue.current = value
    lastReportedValue.current = value
    if (selection != null) {
      const length = field.value.length
      const start = Math.min(selection.start, length)
      const end = Math.min(selection.end ?? selection.start, length)
      if (field.selectionStart !== start || field.selectionEnd !== end) {
        try {
          field.setSelectionRange(start, end)
        } catch {}
      }
    }
  })
  const hasSuggestion = onAcceptSuggestion !== undefined
  // Scroll containers reset inherited touch-action in Blink/WebKit; set it on the textarea so rightward swipes don't pointercancel.
  useLayoutEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLElement)) {
      return
    }
    field.style.touchAction = hasSuggestion ? 'pan-y' : ''
    return () => {
      field.style.touchAction = ''
    }
  }, [hasSuggestion, input])
  const shown = dictationPreview
    ? `${dictationPreview.before}${dictationPreview.text}${dictationPreview.after}`
    : value || placeholder || ''
  const contentHeight = useTextInputContentHeight(input, shown)
  // Reserve the placeholder's lines so the first keystroke cannot shrink the box and drop the transcript.
  const placeholderHeight = useTextInputContentHeight(input, placeholder ?? '')
  const windowHeight = useWindowDimensions().height
  const keyboardHeight = useKeyboardOcclusion()
  // RN Web already shrinks browser dimensions; shell WebViews report the keyboard separately.
  const visibleHeight = Math.min(windowHeight, window.innerHeight - keyboardHeight)
  const shareMaxHeight = Math.max(MESSAGE_MIN_HEIGHT, Math.round(visibleHeight * MAX_HEIGHT_SHARE))
  const resolvedMaxHeight = Math.min(
    shareMaxHeight,
    allocation?.fieldMaxHeight ?? shareMaxHeight,
    maxHeight ?? shareMaxHeight
  )
  const fitHeight = Math.max(contentHeight ?? 0, placeholderHeight ?? 0, minHeight ?? 0)
  const sizing = {
    ...(fitHeight > 0 ? fitTextInputHeight(fitHeight, resolvedMaxHeight) : undefined),
    maxHeight: resolvedMaxHeight
  }
  const copied = Boolean(skillToken || dictationPreview)
  // Keep one tree so adding/removing a skill or dictation cannot remount the field and drop focus.
  return (
    <View
      style={styles.frame}
      onLayout={(event) => setFieldHeight(event.nativeEvent.layout.height)}
    >
      {copied ? (
        <MobileNativeChatComposerFieldCopy
          value={value}
          skillToken={skillToken}
          dictationPreview={dictationPreview}
          fieldHeight={fieldHeight}
          scrollTop={scrollTop}
        />
      ) : null}
      <TextInput
        ref={input}
        defaultValue={initialValue}
        style={[composerInputStyles.messageText, sizing, copied ? clearText(colors).field : null]}
        onScroll={skillToken ? (event) => setScrollTop(scrollTopOf(event)) : undefined}
        placeholder={dictationPreview ? undefined : placeholder}
        {...props}
        onChange={
          onChange
            ? (event) => {
                lastReportedValue.current = event.nativeEvent.text
                onChange(event)
              }
            : undefined
        }
        onChangeText={(next) => {
          lastReportedValue.current = next
          onChangeText?.(next)
        }}
        onKeyPress={(event) => {
          onKeyPress?.(event)
          const key = event.nativeEvent
          if (event.defaultPrevented || !(key instanceof KeyboardEvent)) {
            return
          }
          const currentField: unknown = input.current
          const liveEmpty =
            currentField instanceof HTMLTextAreaElement ? currentField.value === '' : true
          const action = mobileNativeChatComposerFieldKeyAction(key, {
            composingText: composingText.current,
            primaryModifier: primaryModifierKey(),
            canSubmit: onKeyboardSubmit !== undefined,
            canAcceptSuggestion: onAcceptSuggestion !== undefined && value === '' && liveEmpty
          })
          if (action === 'pass') {
            return
          }
          event.preventDefault()
          if (action === 'submit') {
            onKeyboardSubmit?.()
          } else if (action === 'accept-suggestion') {
            onAcceptSuggestion?.()
          }
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    overflow: 'hidden'
  }
})
