import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { TextInput, useWindowDimensions, type TextInputInstance } from 'react-native'
import { promptDocument } from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import { nativeChatPromptPillKey } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'
import {
  MESSAGE_MAX_HEIGHT,
  MESSAGE_MIN_HEIGHT
} from '../../../../components/composer-input/composer-input-styles'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatComposerAllocation } from './MobileNativeChatComposerAllocation'
import { MobileBotMentionPill } from './MobileBotMentionPill.web'
import {
  DictationCopy,
  FIELD_TEXT_STYLE as TEXT_STYLE
} from './MobileNativeChatComposerDictationCopy.web'
import {
  createBotPillViews,
  DRAFT_SYNC,
  draftSyncTransaction,
  endUndoStep,
  mobileBotPromptExtensions,
  promptSlice,
  promptSliceText,
  promptText,
  promptTextOffset,
  promptTextPosition,
  resetHistory,
  syncFieldState
} from './mobile-bot-prompt-document.web'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { mobileNativeChatComposerFieldKeyAction } from './mobile-native-chat-composer-field-key'

const MAX_HEIGHT_SHARE = 0.35

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web's TextInput instance is its DOM node; callers focus, blur, measure or register it.
const asTextInput = (node: HTMLElement) => node as unknown as TextInputInstance

function flushDomObserver(view: EditorView): void {
  const observer: unknown = Reflect.get(view, 'domObserver')
  if (typeof observer === 'object' && observer !== null) {
    for (const method of ['forceFlush', 'flush']) {
      const fn: unknown = Reflect.get(observer, method)
      if (typeof fn === 'function') {
        Reflect.apply(fn, observer, [])
      }
    }
  }
}

export function MobileNativeChatComposerField(props: MobileNativeChatComposerFieldProps) {
  const { value, skillToken, dictationPreview, placeholder, ref, mentionBots, draftScopeKey } =
    props
  const { selection, editable, minHeight, maxHeight, placeholderTextColor } = props
  const colors = useMobileColors()
  const allocation = useMobileNativeChatComposerAllocation()
  const mountRef = useRef<HTMLDivElement>(null)
  const [pills] = useState(createBotPillViews)
  const pillViews = useSyncExternalStore(pills.subscribe, pills.read, pills.read)
  const [editor, setEditor] = useState<Editor | null>(null)
  const composingText = useRef('')
  const resettingComposition = useRef(false)
  const draftScope = useRef(draftScopeKey)
  const initialValue = useRef(value)

  const endActiveComposition = (view: EditorView): void => {
    const wasFocused = document.activeElement === view.dom
    resettingComposition.current = true
    composingText.current = ''
    try {
      if (wasFocused) {
        view.dom.blur()
      }
      if (view.composing) {
        view.dom.dispatchEvent(new CompositionEvent('compositionend'))
      }
      flushDomObserver(view)
      if (wasFocused) {
        view.focus()
      }
    } finally {
      resettingComposition.current = false
    }
  }

  const transacted = useEffectEvent((view: EditorView, docChanged: boolean, synced: boolean) => {
    const { doc, selection: sel } = view.state
    const text = promptText(doc)
    if (docChanged && !synced && !resettingComposition.current) {
      props.onChangeText?.(text)
    }
    const start = promptTextOffset(doc, sel.from)
    const end = promptTextOffset(doc, sel.to)
    props.onSelectionChange?.({ nativeEvent: { selection: { start, end }, text } })
  })
  const keyDown = useEffectEvent((view: EditorView, event: KeyboardEvent): void => {
    const action = mobileNativeChatComposerFieldKeyAction(event, {
      composingText: composingText.current,
      primaryModifier: primaryModifierKey(),
      canSubmit: props.onKeyboardSubmit !== undefined,
      canAcceptSuggestion: props.onAcceptSuggestion !== undefined && value === ''
    })
    if (action === 'pass') {
      return
    }
    event.preventDefault()
    if (action === 'submit') {
      flushDomObserver(view)
      props.onKeyboardSubmit?.()
    } else if (action === 'accept-suggestion') {
      props.onAcceptSuggestion?.()
    }
  })
  const paste = useEffectEvent((view: EditorView, event: ClipboardEvent): boolean => {
    props.onWebPaste?.(event)
    if (!event.defaultPrevented) {
      event.preventDefault()
      const text = event.clipboardData?.getData('text/plain')
      if (text && editable !== false) {
        if (view.composing) {
          endActiveComposition(view)
        }
        view.dispatch(
          view.state.tr
            .replaceSelection(promptSlice(view.state.schema, text.replace(/\r\n?/g, '\n')))
            .scrollIntoView()
            .setMeta('uiEvent', 'paste')
        )
      }
    }
    return true
  })
  const beforeInput = useEffectEvent((view: EditorView, event: InputEvent): boolean => {
    const key =
      event.inputType === 'deleteContentBackward'
        ? 'Backspace'
        : event.inputType === 'deleteContentForward'
          ? 'Delete'
          : null
    const block =
      event.cancelable &&
      ((editable === false && !view.composing) ||
        (key !== null && nativeChatPromptPillKey(view, key)))
    if (block) {
      event.preventDefault()
    }
    return block
  })
  const handleFocus = useEffectEvent((view: EditorView, focused: boolean): boolean => {
    if (!resettingComposition.current) {
      if (focused) {
        // Register with RN Web so Keyboard.dismiss() blurs this contenteditable field too.
        TextInput.State?.focusTextInput?.(asTextInput(view.dom))
        props.onFocus?.()
      } else {
        TextInput.State?.currentlyFocusedField?.()
        props.onBlur?.()
      }
    }
    return false
  })

  useLayoutEffect(() => {
    const element = mountRef.current
    if (!element) {
      return
    }
    const handleComposition = (text: string) => {
      composingText.current = text
      return false
    }
    const instance = new Editor({
      element,
      extensions: mobileBotPromptExtensions(pills.nodeView),
      content: promptDocument(initialValue.current),
      editorProps: {
        handleScrollToSelection: (view) => {
          const caret = view.coordsAtPos(view.state.selection.head)
          const box = view.dom.getBoundingClientRect()
          view.dom.scrollTop +=
            caret.top < box.top
              ? caret.top - box.top
              : caret.bottom > box.bottom
                ? caret.bottom - box.bottom
                : 0
          return true
        },
        clipboardTextSerializer: promptSliceText,
        handleDOMEvents: {
          paste: (view, event) => paste(view, event),
          beforeinput: (view, event) => beforeInput(view, event),
          compositionstart: () => handleComposition(''),
          compositionupdate: (_view, event) => handleComposition(event.data),
          compositionend: () => handleComposition(''),
          focus: (view) => handleFocus(view, true),
          blur: (view) => handleFocus(view, false)
        }
      }
    })
    // Capture-phase keydown runs ahead of ProseMirror, which skips Android Chrome Enter and composing keys.
    const onKeyDown = (event: KeyboardEvent) =>
      void (!event.defaultPrevented && keyDown(instance.view, event))
    instance.view.dom.addEventListener('keydown', onKeyDown, true)
    if (document.activeElement === instance.view.dom) {
      TextInput.State?.focusTextInput?.(asTextInput(instance.view.dom))
    }
    instance.on('transaction', ({ transaction }) => {
      if (transaction.docChanged || transaction.selectionSet) {
        transacted(instance.view, transaction.docChanged, transaction.getMeta(DRAFT_SYNC) === true)
      }
    })
    setEditor(instance)
    return () => {
      instance.view.dom.removeEventListener('keydown', onKeyDown, true)
      if (document.activeElement === instance.view.dom) {
        TextInput.State?.blurTextInput?.(asTextInput(instance.view.dom))
      }
      setEditor(null)
      instance.destroy()
    }
  }, [pills])

  useLayoutEffect(() => {
    if (!editor || !ref) {
      return
    }
    ref.current = asTextInput(editor.view.dom)
    return () => {
      ref.current = null
    }
  }, [editor, ref])

  useLayoutEffect(() => {
    const view = editor?.view
    if (!view) {
      return
    }
    const switched = draftScope.current !== draftScopeKey
    draftScope.current = draftScopeKey
    let sync = draftSyncTransaction(view.state, value)
    if (view.composing && (sync || switched)) {
      endActiveComposition(view)
      sync = draftSyncTransaction(view.state, value)
    }
    if (sync) {
      view.dispatch(sync)
      endUndoStep(view)
    }
    if (switched || (sync && value === '')) {
      resetHistory(view)
    }
    if (!selection) {
      return
    }
    const { doc, selection: sel } = view.state
    const from = promptTextPosition(doc, selection.start, 'after')
    const to = promptTextPosition(doc, selection.end ?? selection.start, 'after')
    if (sel.from !== from || sel.to !== to) {
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(doc, from, to))
          .setMeta(DRAFT_SYNC, true)
          .scrollIntoView()
      )
    }
  }, [editor, value, selection?.start, selection?.end, draftScopeKey])

  const visibleHeight = Math.min(
    useWindowDimensions().height,
    window.innerHeight - useKeyboardOcclusion()
  )
  const shareMaxHeight = Math.max(MESSAGE_MIN_HEIGHT, Math.round(visibleHeight * MAX_HEIGHT_SHARE))
  const resolvedMaxHeight = Math.min(
    MESSAGE_MAX_HEIGHT,
    shareMaxHeight,
    allocation?.fieldMaxHeight ?? shareMaxHeight,
    maxHeight ?? shareMaxHeight
  )
  const floor = Math.min(Math.max(MESSAGE_MIN_HEIGHT, minHeight ?? 0), resolvedMaxHeight)
  useLayoutEffect(() => {
    const view = editor?.view
    if (!view) {
      return
    }
    syncFieldState(view, skillToken, editable === false)
    const field = view.dom
    Object.assign(field.style, {
      ...TEXT_STYLE,
      minHeight: `${floor}px`,
      maxHeight: `${resolvedMaxHeight}px`,
      overflowY: 'auto',
      outline: 'none',
      color: colors.textPrimary,
      caretColor: colors.textPrimary,
      opacity: dictationPreview ? '0' : '',
      touchAction: props.onAcceptSuggestion !== undefined ? 'pan-y' : ''
    })
    field.style.setProperty('--mobile-skill-token', colors.skillToken)
    field.style.setProperty('--mobile-skill-surface', colors.skillTokenSurface)
    field.setAttribute('role', 'textbox')
    field.setAttribute('aria-multiline', 'true')
    field.setAttribute('autocapitalize', 'sentences')
    field.setAttribute('aria-label', props.accessibilityLabel ?? placeholder ?? '')
    field.setAttribute('aria-readonly', String(editable === false))
    if (props.accessibilityHint) {
      field.setAttribute('aria-description', props.accessibilityHint)
    } else {
      field.removeAttribute('aria-description')
    }
  })

  return (
    <div style={{ display: 'grid', width: '100%', position: 'relative' }}>
      <div ref={mountRef} style={{ gridArea: '1 / 1', minWidth: 0 }} />
      {placeholder && !dictationPreview ? (
        <div
          aria-hidden
          style={{
            ...TEXT_STYLE,
            color:
              typeof placeholderTextColor === 'string' ? placeholderTextColor : colors.textMuted,
            pointerEvents: 'none',
            maxHeight: resolvedMaxHeight,
            overflow: 'hidden',
            visibility: value === '' ? 'visible' : 'hidden'
          }}
        >
          {placeholder}
        </div>
      ) : null}
      {dictationPreview ? (
        <DictationCopy
          preview={dictationPreview}
          skillToken={skillToken}
          bots={mentionBots}
          maxHeight={resolvedMaxHeight}
        />
      ) : null}
      {pillViews.map((pill) =>
        createPortal(
          <MobileBotMentionPill attrs={pill.attrs} selected={pill.selected} bots={mentionBots} />,
          pill.dom,
          pill.key
        )
      )}
    </div>
  )
}
