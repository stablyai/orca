import { useMobileNativeChatComposerAllocation } from './MobileNativeChatComposerAllocation'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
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
import { useChatHardwareEnterToSend } from '../../preferences/mobile-chat-keyboard-settings'
import {
  submitMobileChatHardwareReturn,
  submitMobileChatKeyboardEvent
} from './mobile-chat-keyboard-submit'
import { hostOs } from '../../../../platform/host-os'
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

export function MobileNativeChatComposerField({
  value,
  skillToken,
  dictationPreview,
  placeholder,
  ref,
  onKeyboardSubmit,
  dictating = false,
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
  const ownRef = useRef<TextInputInstance>(null)
  const composing = useRef(false)
  const composingText = useRef('')
  const enterToSend = useChatHardwareEnterToSend()
  const hardwareReturnEnabled =
    enterToSend && Boolean(onKeyboardSubmit) && !dictating && !dictationPreview
  const input = ref ?? ownRef
  useTextInputSelectionReveal(input)
  const paste = useEffectEvent((event: ClipboardEvent) => onWebPaste?.(event))
  const hardwareReturn = useEffectEvent(() => {
    if (onKeyboardSubmit) {
      submitMobileChatHardwareReturn({
        enterToSend,
        composing: composing.current,
        dictating: dictating || Boolean(dictationPreview),
        submit: onKeyboardSubmit
      })
    }
  })
  useEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLElement)) {
      return
    }
    field.setAttribute('data-orca-hardware-enter-to-send', String(hardwareReturnEnabled))
    document.dispatchEvent(new Event('orca-chat-keyboard-policy'))
    return () => {
      field.removeAttribute('data-orca-hardware-enter-to-send')
      document.dispatchEvent(new Event('orca-chat-keyboard-policy'))
    }
  }, [input, hardwareReturnEnabled])
  const finishComposition = useEffectEvent((field: HTMLTextAreaElement) => {
    composingText.current = ''
    const currentField: unknown = input.current
    if (currentField === field && !field.readOnly && field.value !== value) {
      // Reconcile a DOM-only IME commit through the same change handler as typing.
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  // react-native-web forwards no paste prop; its TextInput ref is the textarea itself.
  useEffect(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    const listener = (event: ClipboardEvent) => paste(event)
    const startComposition = () => {
      composing.current = true
      composingText.current = ''
    }
    const updateComposition = (event: CompositionEvent) => {
      composingText.current = event.data
    }
    const endComposition = () => {
      composing.current = false
      finishComposition(field)
    }
    const returnListener = () => {
      if (document.activeElement === field) {
        hardwareReturn()
      }
    }
    field.addEventListener('paste', listener)
    field.addEventListener('compositionstart', startComposition)
    field.addEventListener('compositionupdate', updateComposition)
    field.addEventListener('compositionend', endComposition)
    field.addEventListener('orca-chat-hardware-return', returnListener)
    return () => {
      field.removeEventListener('paste', listener)
      field.removeEventListener('compositionstart', startComposition)
      field.removeEventListener('compositionupdate', updateComposition)
      field.removeEventListener('compositionend', endComposition)
      field.removeEventListener('orca-chat-hardware-return', returnListener)
    }
  }, [input])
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
        value={value}
        style={[composerInputStyles.messageText, sizing, copied ? clearText(colors).field : null]}
        onScroll={skillToken ? (event) => setScrollTop(scrollTopOf(event)) : undefined}
        placeholder={dictationPreview ? undefined : placeholder}
        {...props}
        onKeyPress={(event) => {
          onKeyPress?.(event)
          const key = event.nativeEvent
          if (event.defaultPrevented || !(key instanceof KeyboardEvent)) {
            return
          }
          const action = mobileNativeChatComposerFieldKeyAction(key, {
            composingText: composingText.current,
            primaryModifier: primaryModifierKey(),
            canSubmit: onKeyboardSubmit !== undefined,
            canAcceptSuggestion:
              onAcceptSuggestion !== undefined && value === '' && !dictating && !dictationPreview
          })
          if (action !== 'pass') {
            event.preventDefault()
            if (action === 'submit') {
              onKeyboardSubmit?.(true)
            } else if (action === 'accept-suggestion') {
              onAcceptSuggestion?.()
            }
            return
          }
          if (onKeyboardSubmit) {
            submitMobileChatKeyboardEvent(key, {
              enterToSend,
              requiresNativeHardwareReturn: hostOs() === 'ios',
              composing: composing.current,
              dictating: dictating || Boolean(dictationPreview),
              primaryModifier: primaryModifierKey(),
              submit: onKeyboardSubmit
            })
            // The DOM event and React's wrapper are not always the same object.
            if (key.defaultPrevented) {
              event.preventDefault()
            }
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
