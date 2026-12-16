import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useWindowDimensions } from 'react-native'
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
  setFieldLocked,
  setLeadingSkill
} from './mobile-bot-prompt-document.web'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'
import { mobileNativeChatComposerFieldKeyAction } from './mobile-native-chat-composer-field-key'

// Share of the space above the keyboard the field may grow into before it scrolls.
const MAX_HEIGHT_SHARE = 0.35
/** One stable editor from first keystroke to clear: picked bots are pills in the text, while the
 *  parent's raw draft stays the text it reads and writes. */
export function MobileNativeChatComposerField({
  value,
  skillToken,
  dictationPreview,
  placeholder,
  ref,
  onKeyboardSubmit,
  onAcceptSuggestion,
  onWebPaste,
  minHeight,
  maxHeight,
  mentionBots,
  onChangeText,
  onSelectionChange,
  selection,
  onFocus,
  onBlur,
  editable,
  accessibilityLabel,
  accessibilityHint,
  placeholderTextColor
}: MobileNativeChatComposerFieldProps) {
  const colors = useMobileColors()
  const allocation = useMobileNativeChatComposerAllocation()
  const mountRef = useRef<HTMLDivElement>(null)
  const [pills] = useState(createBotPillViews)
  const pillViews = useSyncExternalStore(pills.subscribe, pills.read, pills.read)
  const [editor, setEditor] = useState<Editor | null>(null)
  // Bumped once a composition has ended, so a draft held back during it lands.
  const [compositions, setCompositions] = useState(0)
  // The text of the open composition, which the key handler cannot read from the field.
  const composingText = useRef('')
  // A draft the parent set while an IME composed, which its last commit must not overwrite.
  const heldDraft = useRef<string | null>(null)
  // Later drafts land through the sync below; the editor starts from the first.
  const initialValue = useRef(value)

  const transacted = useEffectEvent((view: EditorView, docChanged: boolean, synced: boolean) => {
    const text = promptText(view.state.doc)
    if (docChanged && !synced && heldDraft.current === null) {
      onChangeText?.(text)
    }
    const { from, to } = view.state.selection
    const start = promptTextOffset(view.state.doc, from)
    const end = promptTextOffset(view.state.doc, to)
    onSelectionChange?.({ nativeEvent: { selection: { start, end }, text } })
  })
  const keyDown = useEffectEvent((view: EditorView, event: KeyboardEvent): boolean => {
    const action = mobileNativeChatComposerFieldKeyAction(event, {
      composingText: composingText.current,
      primaryModifier: primaryModifierKey(),
      canSubmit: onKeyboardSubmit !== undefined,
      canAcceptSuggestion: onAcceptSuggestion !== undefined && value === ''
    })
    if (action === 'pass') {
      return false
    }
    event.preventDefault()
    if (action === 'submit') {
      // A composing syllable the keyboard sent the chord through is read before the send.
      const observer: unknown = Reflect.get(view, 'domObserver')
      if (
        typeof observer === 'object' &&
        observer !== null &&
        'flush' in observer &&
        typeof observer.flush === 'function'
      ) {
        observer.flush()
      }
      onKeyboardSubmit?.()
    } else if (action === 'accept-suggestion') {
      onAcceptSuggestion?.()
    }
    return true
  })
  const paste = useEffectEvent((view: EditorView, event: ClipboardEvent): boolean => {
    onWebPaste?.(event)
    const text = event.clipboardData?.getData('text/plain')
    if (!event.defaultPrevented && text && editable !== false) {
      // Plain text only, read as a draft is: a bot's token in it becomes its pill.
      const slice = promptSlice(view.state.schema, text.replace(/\r\n?/g, '\n'))
      view.dispatch(
        view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('uiEvent', 'paste')
      )
    }
    return true
  })
  const beforeInput = useEffectEvent((view: EditorView, event: InputEvent): boolean => {
    if (editable === false && event.cancelable && !view.composing) {
      event.preventDefault()
      return true
    }
    // Soft keyboards delete with no key the editor can read: a pill beside the caret goes whole.
    const key =
      event.inputType === 'deleteContentBackward'
        ? 'Backspace'
        : event.inputType === 'deleteContentForward'
          ? 'Delete'
          : null
    if (!key || !event.cancelable || !nativeChatPromptPillKey(view, key)) {
      return false
    }
    event.preventDefault()
    return true
  })
  const focusChanged = useEffectEvent((focused: boolean) => (focused ? onFocus?.() : onBlur?.()))

  useLayoutEffect(() => {
    const element = mountRef.current
    if (!element) {
      return
    }
    const instance: Editor = new Editor({
      element,
      extensions: mobileBotPromptExtensions(pills.nodeView),
      content: promptDocument(initialValue.current),
      editorProps: {
        handleKeyDown: (view, event) => keyDown(view, event),
        handlePaste: (view, event) => paste(view, event),
        // Reveal the caret inside the field only, never by scrolling the transcript.
        handleScrollToSelection: (view) => {
          const field = view.dom
          const caret = view.coordsAtPos(view.state.selection.head)
          const box = field.getBoundingClientRect()
          if (caret.top < box.top) {
            field.scrollTop -= box.top - caret.top
          } else if (caret.bottom > box.bottom) {
            field.scrollTop += caret.bottom - box.bottom
          }
          return true
        },
        clipboardTextSerializer: promptSliceText,
        handleDOMEvents: {
          beforeinput: (view, event) => beforeInput(view, event),
          compositionstart: () => {
            composingText.current = ''
            return false
          },
          compositionupdate: (_view, event) => {
            composingText.current = event.data
            return false
          },
          compositionend: () => {
            composingText.current = ''
            // After the editor reads the composition's last change.
            setTimeout(() => setCompositions((count) => count + 1), 0)
            return false
          },
          focus: () => {
            focusChanged(true)
            return false
          },
          blur: () => {
            focusChanged(false)
            return false
          }
        }
      }
    })
    instance.on('transaction', ({ transaction }) => {
      if (transaction.docChanged || transaction.selectionSet) {
        transacted(instance.view, transaction.docChanged, transaction.getMeta(DRAFT_SYNC) === true)
      }
    })
    setEditor(instance)
    return () => {
      setEditor(null)
      instance.destroy()
    }
  }, [pills])

  // The focusable node is the field: focus, blur, keyboard and allocation all read it.
  useLayoutEffect(() => {
    if (!editor || !ref) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web's TextInput instance is its DOM node too; callers only focus, blur or measure it.
    ref.current = editor.view.dom as unknown as NonNullable<typeof ref.current>
    return () => {
      ref.current = null
    }
  }, [editor, ref])

  // The parent's draft, and a caret it asked for, land as the fewest changes the text needs.
  useLayoutEffect(() => {
    const view = editor?.view
    if (!view) {
      return
    }
    if (view.composing) {
      heldDraft.current = value === promptText(view.state.doc) ? null : value
      return
    }
    heldDraft.current = null
    const sync = draftSyncTransaction(view.state, value)
    if (sync) {
      view.dispatch(sync)
      endUndoStep(view)
      if (value === '') {
        resetHistory(view)
      }
    }
    if (selection) {
      const { doc } = view.state
      const from = promptTextPosition(doc, selection.start, 'after')
      const to = promptTextPosition(doc, selection.end ?? selection.start, 'after')
      if (view.state.selection.from !== from || view.state.selection.to !== to) {
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(doc, from, to))
            .setMeta(DRAFT_SYNC, true)
            .scrollIntoView()
        )
      }
    }
  }, [editor, value, selection?.start, selection?.end, compositions])

  useLayoutEffect(() => {
    if (editor) {
      setLeadingSkill(editor.view, skillToken)
    }
  }, [editor, skillToken])
  useLayoutEffect(() => {
    if (editor) {
      setFieldLocked(editor.view, editable === false)
    }
  }, [editor, editable])

  const windowHeight = useWindowDimensions().height
  const keyboardHeight = useKeyboardOcclusion()
  // RN Web already shrinks browser dimensions; shell WebViews report the keyboard separately.
  const visibleHeight = Math.min(windowHeight, window.innerHeight - keyboardHeight)
  const shareMaxHeight = Math.max(MESSAGE_MIN_HEIGHT, Math.round(visibleHeight * MAX_HEIGHT_SHARE))
  // Seven lines at most, as natively; less where the space above the keyboard or the caller says.
  const resolvedMaxHeight = Math.min(
    MESSAGE_MAX_HEIGHT,
    shareMaxHeight,
    allocation?.fieldMaxHeight ?? shareMaxHeight,
    maxHeight ?? shareMaxHeight
  )
  const floor = Math.min(Math.max(MESSAGE_MIN_HEIGHT, minHeight ?? 0), resolvedMaxHeight)
  const hasSuggestion = onAcceptSuggestion !== undefined
  useLayoutEffect(() => {
    const field = editor?.view.dom
    if (!field) {
      return
    }
    Object.assign(field.style, {
      ...TEXT_STYLE,
      minHeight: `${floor}px`,
      maxHeight: `${resolvedMaxHeight}px`,
      overflowY: 'auto',
      outline: 'none',
      color: colors.textPrimary,
      caretColor: colors.textPrimary,
      opacity: dictationPreview ? '0' : '',
      // Scroll containers reset inherited touch-action; rightward swipes over a suggestion must not pointercancel.
      touchAction: hasSuggestion ? 'pan-y' : ''
    })
    // The leading skill's decoration reads these, so a theme change needs no new editor.
    field.style.setProperty('--mobile-skill-token', colors.skillToken)
    field.style.setProperty('--mobile-skill-surface', colors.skillTokenSurface)
    field.setAttribute('role', 'textbox')
    field.setAttribute('aria-multiline', 'true')
    field.setAttribute('autocapitalize', 'sentences')
    field.setAttribute('aria-label', accessibilityLabel ?? placeholder ?? '')
    field.setAttribute('aria-readonly', String(editable === false))
    if (accessibilityHint) {
      field.setAttribute('aria-description', accessibilityHint)
    } else {
      field.removeAttribute('aria-description')
    }
  })

  return (
    <div style={{ display: 'grid', width: '100%', position: 'relative' }}>
      <div ref={mountRef} style={{ gridArea: '1 / 1', minWidth: 0 }} />
      {placeholder && !dictationPreview ? (
        // Kept in the grid while typing, so the first keystroke cannot shrink the box.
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
