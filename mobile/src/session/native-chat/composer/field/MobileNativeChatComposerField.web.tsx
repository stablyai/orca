import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { TextInput, useWindowDimensions, type TextInputInstance } from 'react-native'
import { groupMentionSeparators } from '../../../../../../src/shared/native-chat/input/composer/dom/group-mention-separators'
import { nativeChatPromptPillKey } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'
import {
  MESSAGE_MAX_HEIGHT,
  MESSAGE_MIN_HEIGHT
} from '../../../../components/composer-input/composer-input-styles'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { isAndroidUserAgent } from '../../../../platform/text-input/live-input-composing-range'
import { RouteBackActiveContext, ScreenCoveredContext } from '../../../../navigation/route-shown'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatPasteText } from '../attachments/mobile-native-chat-composer-paste'
import { useMobileNativeChatComposerAllocation } from './MobileNativeChatComposerAllocation'
import { MobilePromptPillPortals } from './MobileBotMentionPill.web'
import { DictationCopy, FIELD_TEXT_STYLE } from './MobileNativeChatComposerDictationCopy.web'
import { createPromptComposition, flushDomObserver } from './mobile-prompt-composition.web'
import * as promptDoc from './mobile-bot-prompt-document.web'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { mobileNativeChatComposerFieldKeyAction } from './mobile-native-chat-composer-field-key'
import {
  PromptSuggestionSwipeOverflow,
  promptSuggestionSwipeStyle
} from './PromptSuggestionSwipeOverflow'

const MAX_HEIGHT_SHARE = 0.35
const DELETE_KEYS: Record<string, 'Backspace' | 'Delete'> = {
  deleteContentBackward: 'Backspace',
  deleteContentForward: 'Delete'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web's TextInput instance is its DOM node; callers focus, blur, measure or register it.
const asTextInput = (node: HTMLElement) => node as unknown as TextInputInstance

function revealCaret(view: EditorView): void {
  const box = view.dom.getBoundingClientRect()
  if (box.bottom > box.top) {
    const c = view.coordsAtPos(view.state.selection.head)
    view.dom.scrollTop +=
      c.top < box.top ? c.top - box.top : c.bottom > box.bottom ? c.bottom - box.bottom : 0
  }
}

function clearUnfocusedCaret(field: HTMLElement): void {
  const selection = document.getSelection()
  if (document.activeElement !== field && field.contains(selection?.anchorNode ?? null)) {
    selection?.removeAllRanges()
  }
}

export function MobileNativeChatComposerField(props: MobileNativeChatComposerFieldProps) {
  const { value, skillToken, dictationPreview, placeholder, ref, mentionBots, draftScopeKey } =
    props
  const { selection, editable, minHeight, maxHeight, placeholderTextColor, imageCount = 0 } = props
  const colors = useMobileColors()
  const allocation = useMobileNativeChatComposerAllocation()
  const mountRef = useRef<HTMLDivElement>(null)
  const [pills] = useState(promptDoc.createBotPillViews)
  const [editor, setEditor] = useState<Editor | null>(null)
  const liveEditor = useRef<Editor | null>(null)
  const [composition] = useState(createPromptComposition)
  const draftScope = useRef(draftScopeKey)
  const initial = useRef({ value, imageCount })
  const reported = useRef(false)
  const groupRoom = !!props.roomMentions
  const members = useEffectEvent(() => props.roomMentions)

  const reportSelection = useEffectEvent((view: EditorView) => {
    reported.current = true
    const { doc, selection: sel } = view.state
    const start = promptDoc.promptTextOffset(doc, sel.from)
    const end = sel.empty ? start : promptDoc.promptTextOffset(doc, sel.to)
    props.onSelectionChange?.({
      nativeEvent: { selection: { start, end }, text: promptDoc.promptText(doc) }
    })
  })
  const transacted = useEffectEvent((view: EditorView, tr: EditorView['state']['tr']): void => {
    if (
      (!tr.docChanged && !tr.selectionSet) ||
      tr.getMeta(promptDoc.DRAFT_SYNC) === true ||
      !composition.accept(tr)
    ) {
      return
    }
    reportSelection(view)
    if (tr.docChanged) {
      props.onChangeText?.(promptDoc.promptText(view.state.doc))
    }
  })
  // Separate useEffectEvent so submit reads the fresh props committed by flushSync(flushDomObserver).
  const submit = useEffectEvent(() => props.onKeyboardSubmit?.())
  const keyDown = useEffectEvent((view: EditorView, event: KeyboardEvent): void => {
    composition.keyDown(event)
    const action = mobileNativeChatComposerFieldKeyAction(event, {
      composingText: composition.text,
      primaryModifier: primaryModifierKey(),
      canSubmit: props.onKeyboardSubmit !== undefined,
      canAcceptSuggestion: props.onAcceptSuggestion !== undefined && value === ''
    })
    if (action === 'pass') {
      return
    }
    event.preventDefault()
    if (action === 'submit') {
      flushSync(() => flushDomObserver(view))
      submit()
    } else if (action === 'newline') {
      flushDomObserver(view)
      const newline = promptDoc.promptSlice(view.state.schema, '\n')
      view.dispatch(view.state.tr.replaceSelection(newline).scrollIntoView())
    } else if (action === 'accept-suggestion') {
      props.onAcceptSuggestion?.()
    }
  })
  const paste = useEffectEvent((view: EditorView, event: ClipboardEvent): boolean => {
    props.onWebPaste?.(event)
    if (!event.defaultPrevented) {
      event.preventDefault()
      const text = mobileNativeChatPasteText(event)
      if (text && editable !== false) {
        composition.reset(view, 'paste')
        view.dispatch(
          view.state.tr
            .replaceSelection(
              promptDoc.promptSlice(view.state.schema, text.replace(/\r\n?/g, '\n'), imageCount)
            )
            .scrollIntoView()
            .setMeta('uiEvent', 'paste')
        )
      }
    }
    return true
  })
  const beforeInput = useEffectEvent((view: EditorView, event: InputEvent): boolean => {
    composition.beforeInput(view, event)
    if (event.defaultPrevented) {
      return true
    }
    const key = DELETE_KEYS[event.inputType]
    if (
      key === 'Backspace' &&
      event.cancelable &&
      !view.composing &&
      view.state.selection instanceof NodeSelection &&
      isAndroidUserAgent()
    ) {
      // Gboard can collapse a selected pill to its trailing caret before selectionchange arrives.
      flushDomObserver(view)
    }
    const block =
      event.cancelable &&
      ((editable === false && !view.composing) ||
        (key !== undefined && nativeChatPromptPillKey(view, key)))
    if (block) {
      event.preventDefault()
      return true
    }
    if (
      key === 'Backspace' &&
      isAndroidUserAgent() &&
      document.getSelection()?.isCollapsed === false
    ) {
      // Gboard can retype a selected word unchanged, fooling ProseMirror's delayed Backspace retry.
      flushDomObserver(view, 'flushSoon')
      return true
    }
    return false
  })
  const handleFocus = useEffectEvent((view: EditorView, focused: boolean): boolean => {
    // An open sheet takes the focus back before this runs; asking for it again would never end.
    const taken = focused && document.activeElement !== view.dom
    if (!composition.resetting && !taken) {
      if (focused) {
        // A sheet's focus trap has taken the focus back already; asking again would go round forever.
        if (document.activeElement !== view.dom) {
          return false
        }
        // Register with RN Web so Keyboard.dismiss() blurs this contenteditable field too.
        TextInput.State?.focusTextInput?.(asTextInput(view.dom))
        props.onFocus?.()
      } else {
        TextInput.State?.currentlyFocusedField?.()
        if (props.onAcceptSuggestion) {
          clearUnfocusedCaret(view.dom)
        }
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
    const instance = new Editor({
      element,
      extensions: [
        ...promptDoc.mobileBotPromptExtensions(pills.nodeView, pills.flush),
        ...(groupRoom ? [groupMentionSeparators(promptDoc, promptDoc.DRAFT_SYNC, members)] : [])
      ],
      content: promptDoc.mobilePromptDocument(initial.current.value, initial.current.imageCount),
      editorProps: {
        attributes: {
          'data-native-chat-prompt-editor': 'true',
          role: 'textbox',
          'aria-multiline': 'true',
          autocapitalize: 'sentences'
        },
        handleScrollToSelection: (view) => {
          revealCaret(view)
          return true
        },
        clipboardTextSerializer: promptDoc.promptSliceText,
        handleDOMEvents: {
          paste: (view, event) => paste(view, event),
          beforeinput: (view, event) => beforeInput(view, event),
          compositionstart: composition.start,
          compositionupdate: composition.update,
          compositionend: composition.end,
          focus: (view) => handleFocus(view, true),
          blur: (view) => handleFocus(view, false)
        }
      }
    })
    // A focus nobody aimed, as when a queued message opens for editing, goes on after its text.
    const { tr } = instance.state
    tr.setSelection(TextSelection.atEnd(tr.doc)).setMeta(promptDoc.DRAFT_SYNC, true)
    instance.view.dispatch(tr)
    const { dom } = instance.view
    // Android WebView puts the caret of a bare focus() at the start; ProseMirror's focus restores its own.
    const focus = dom.focus.bind(dom)
    dom.focus = (options) => {
      const wasFocused = document.activeElement === dom
      focus(options)
      if (!wasFocused && document.activeElement === dom && !composition.resetting) {
        instance.view.focus()
      }
    }
    // Capture-phase keydown runs ahead of ProseMirror, which skips Android Chrome Enter and composing keys.
    const onKeyDown = (event: KeyboardEvent) =>
      void (!event.defaultPrevented && keyDown(instance.view, event))
    dom.addEventListener('keydown', onKeyDown, true)
    // Added after ProseMirror's own listener, so its composition is closed before the restore.
    const undoLateCommit = () => composition.restore(instance.view)
    dom.addEventListener('compositionend', undoLateCommit)
    let size = ''
    const resize =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            const next = `${dom.clientWidth},${dom.clientHeight}`
            if (size && next !== size && document.activeElement === dom) {
              revealCaret(instance.view)
            }
            size = next
          })
        : null
    resize?.observe(dom)
    if (document.activeElement === dom) {
      TextInput.State?.focusTextInput?.(asTextInput(dom))
    }
    instance.on('transaction', ({ transaction }) => transacted(instance.view, transaction))
    liveEditor.current = instance
    setEditor(instance)
    return () => {
      resize?.disconnect()
      dom.removeEventListener('keydown', onKeyDown, true)
      dom.removeEventListener('compositionend', undoLateCommit)
      if (document.activeElement === dom) {
        TextInput.State?.blurTextInput?.(asTextInput(dom))
      }
      liveEditor.current = null
      setEditor(null)
      composition.destroy()
      instance.destroy()
      pills.flush()
    }
  }, [pills, groupRoom])

  // Read off the ref, not state, so parents' mount effects already find the field.
  useLayoutEffect(() => {
    const instance = liveEditor.current
    if (!instance || !ref) {
      return
    }
    ref.current = asTextInput(instance.view.dom)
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
    // Nobody has put a caret in this draft yet, so an edit from outside must not claim one at its start.
    const untouched = !switched && !reported.current && promptDoc.promptText(view.state.doc) !== ''
    draftScope.current = draftScopeKey
    let sync = promptDoc.draftSyncTransaction(view.state, value, imageCount)
    if ((view.composing || composition.text || composition.pending) && (sync || switched)) {
      composition.reset(view, 'draft')
      sync = promptDoc.draftSyncTransaction(view.state, value, imageCount)
    }
    if (sync) {
      view.dispatch(sync)
      promptDoc.endUndoStep(view)
    }
    if (switched || (sync && value === '')) {
      promptDoc.resetHistory(view)
    }
    let applied = Boolean(sync) && !untouched
    if (selection) {
      const { doc, selection: sel } = view.state
      const from = promptDoc.promptTextPosition(doc, selection.start, 'after')
      const to = promptDoc.promptTextPosition(doc, selection.end ?? selection.start, 'after')
      if (sel.from !== from || sel.to !== to) {
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(doc, from, to))
            .setMeta(promptDoc.DRAFT_SYNC, true)
            .scrollIntoView()
        )
      }
      applied = true
    }
    if (applied) {
      reportSelection(view)
    }
  }, [editor, value, imageCount, selection?.start, selection?.end, draftScopeKey])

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
  const prevMaxHeight = useRef(resolvedMaxHeight)
  useLayoutEffect(() => {
    const view = editor?.view
    if (!view) {
      return
    }
    promptDoc.syncFieldState(view, skillToken, editable === false)
    const field = view.dom
    const shrunk = resolvedMaxHeight < prevMaxHeight.current
    prevMaxHeight.current = resolvedMaxHeight
    Object.assign(field.style, {
      ...FIELD_TEXT_STYLE,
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
    field.setAttribute('aria-label', props.accessibilityLabel ?? placeholder ?? '')
    field.setAttribute('aria-readonly', String(editable === false))
    if (props.accessibilityHint) {
      field.setAttribute('aria-description', props.accessibilityHint)
    } else {
      field.removeAttribute('aria-description')
    }
    if (shrunk && document.activeElement === field) {
      revealCaret(view)
    }
  })

  const offersSuggestion = props.onAcceptSuggestion !== undefined
  const top = useContext(RouteBackActiveContext)
  const covered = useContext(ScreenCoveredContext)
  useLayoutEffect(() => {
    if (!editor || !offersSuggestion) {
      return
    }
    const field = editor.view.dom
    clearUnfocusedCaret(field)
    if (!top || covered) {
      return
    }
    // Dismissing the phone keyboard can leave focus on the page when a suggestion arrives.
    // Focused editors already handle Tab locally. Leave other controls and dialogs alone.
    const onPageTab = (event: KeyboardEvent) => {
      if (
        event.key !== 'Tab' ||
        event.defaultPrevented ||
        event.target !== document.body ||
        document.activeElement !== document.body ||
        document.querySelector('[aria-modal="true"], [role="menu"]') ||
        field.closest('[inert], [aria-hidden="true"]') ||
        !field.getClientRects().length ||
        !editor.isEmpty
      ) {
        return
      }
      keyDown(editor.view, event)
    }
    document.addEventListener('keydown', onPageTab)
    return () => document.removeEventListener('keydown', onPageTab)
  }, [editor, offersSuggestion, top, covered])
  const hintColor =
    typeof placeholderTextColor === 'string' ? placeholderTextColor : colors.textMuted
  return (
    <div
      style={{
        display: 'grid',
        width: '100%',
        position: 'relative',
        ...(offersSuggestion && promptSuggestionSwipeStyle)
      }}
    >
      <div
        data-chat-composer={props.mainComposer && top && !covered ? '' : undefined}
        ref={mountRef}
        style={{ gridArea: '1 / 1', minWidth: 0 }}
      />
      {placeholder && !dictationPreview ? (
        <div
          aria-hidden
          style={{
            ...FIELD_TEXT_STYLE,
            color: hintColor,
            pointerEvents: 'none',
            maxHeight: resolvedMaxHeight,
            overflow: 'hidden',
            visibility: value === '' ? 'inherit' : 'hidden'
          }}
        >
          {placeholder}
        </div>
      ) : null}
      {dictationPreview && (
        <DictationCopy
          preview={dictationPreview}
          skillToken={skillToken}
          bots={mentionBots}
          imageCount={imageCount}
          maxHeight={resolvedMaxHeight}
        />
      )}
      <MobilePromptPillPortals pills={pills} bots={mentionBots} colors={colors} />
      {offersSuggestion && <PromptSuggestionSwipeOverflow />}
    </div>
  )
}
