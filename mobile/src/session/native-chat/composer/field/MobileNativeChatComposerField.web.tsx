import { useMobileNativeChatComposerAllocation } from './MobileNativeChatComposerAllocation'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useWindowDimensions, type TextInputInstance } from 'react-native'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { useTextInputContentHeight } from '../../../../platform/text-input/text-input-content-height'
import { useTextInputSelectionReveal } from '../../../../platform/text-input/text-input-selection-reveal.web'
import { MESSAGE_MIN_HEIGHT } from '../../../../components/composer-input/composer-input-styles'
import { cn, TextInput, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { COMPOSER_MESSAGE_TEXT_CLASS } from './mobile-native-chat-composer-styles'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { MobileNativeChatComposerFieldCopy } from './MobileNativeChatComposerFieldCopy'

// Share of the space above the keyboard the field may grow into before it scrolls.
const MAX_HEIGHT_SHARE = 0.35

// Textareas cannot style tokens: hide their text under a styled copy while preserving the caret. RN types omit caretColor.
function clearText(caretColor: string) {
  return { color: 'transparent', caretColor }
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
  onAcceptSuggestion,
  onKeyPress,
  onWebPaste,
  minHeight,
  maxHeight,
  ...props
}: MobileNativeChatComposerFieldProps) {
  const colors = useUiColors()
  const allocation = useMobileNativeChatComposerAllocation()
  const [scrollTop, setScrollTop] = useState(0)
  const [fieldHeight, setFieldHeight] = useState(0)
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
  const sizing = {
    height:
      Math.min(
        resolvedMaxHeight,
        Math.max(contentHeight ?? 0, placeholderHeight ?? 0, minHeight ?? 0)
      ) || undefined,
    maxHeight: resolvedMaxHeight
  }
  const copied = Boolean(skillToken || dictationPreview)
  // Keep one tree so adding/removing a skill or dictation cannot remount the field and drop focus.
  return (
    <View
      className="w-full overflow-hidden"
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
        className={cn(COMPOSER_MESSAGE_TEXT_CLASS, !copied && 'text-foreground')}
        style={[sizing, copied ? clearText(colors.foreground) : null]}
        onScroll={skillToken ? (event) => setScrollTop(scrollTopOf(event)) : undefined}
        placeholder={dictationPreview ? undefined : placeholder}
        {...props}
        onKeyPress={(event) => {
          onKeyPress?.(event)
          const key = event.nativeEvent
          if (
            event.defaultPrevented ||
            !(key instanceof KeyboardEvent) ||
            key.isComposing ||
            key.keyCode === 229
          ) {
            return
          }
          if (
            onAcceptSuggestion &&
            value === '' &&
            !key.shiftKey &&
            !key.altKey &&
            !key.metaKey &&
            !key.ctrlKey &&
            (key.key === 'Tab' || key.key === 'ArrowRight')
          ) {
            event.preventDefault()
            if (!key.repeat) {
              onAcceptSuggestion()
            }
            return
          }
          if (
            !onKeyboardSubmit ||
            key.key !== 'Enter' ||
            key.shiftKey ||
            key.altKey ||
            !(primaryModifierKey() === 'Meta'
              ? key.metaKey && !key.ctrlKey
              : key.ctrlKey && !key.metaKey)
          ) {
            return
          }
          event.preventDefault()
          if (!key.repeat) {
            onKeyboardSubmit()
          }
        }}
      />
    </View>
  )
}
