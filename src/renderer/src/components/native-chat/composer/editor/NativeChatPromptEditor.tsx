import {
  nativeChatDraftPositions,
  hasUnsavedNativeChatComposerDraftChange
} from '../../drafts/native-chat-composer-draft-memory'
import { useNativeChatPromptOpeningState } from './use-native-chat-prompt-opening-state'
import { resolveNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import { NativeChatPastedTextScopeProvider } from './native-chat-pasted-text-state'
import { writeNativeChatDraftDocument } from '../../drafts/native-chat-draft-views'
import { subscribeToNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'

import { TextSelection } from '@tiptap/pm/state'
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { shallow } from '@/store/shallow'
import { EditorContent } from '@tiptap/react'
import {
  isNativeChatComposerEditorDisposed,
  NativeChatComposerEditorView,
  syncEditorEditable,
  useNativeChatComposerEditor
} from './native-chat-composer-editor-owner'
import Placeholder from '@tiptap/extension-placeholder'
import {
  pastePromptContent,
  promptLeafText,
  promptText,
  promptTextPosition
} from './native-chat-prompt-document'
import { promptTextContent } from './native-chat-prompt-document-text'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import type {
  NativeChatComposerInput,
  NativeChatPromptEditorProps
} from './native-chat-composer-input'
import { NativeChatImageRowProvider } from './NativeChatImageReferencePill'
import { syncSideChatPill, withSideChatPillsAsText } from './native-chat-side-chat-node'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'

import { useNativeChatComposerMount } from '../focus/native-chat-composer-mount'
import { useNativeChatComposerMarkdown } from './markdown/use-native-chat-composer-markdown'
import { useNativeChatPromptEditorHandle } from '../../native-chat-prompt-editor-handle'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatAddedSliceProps,
  stripNativeChatAddedText
} from '../controls/native-chat-hidden-characters'

const NO_IMAGES: readonly string[] = []
const NOT_COMPOSING = (): boolean => false

// `initialValue` only seeds the editor at mount; keep the other props referentially stable or this memo stops helping.
export const NativeChatPromptEditor = memo(
  NativePromptEditor,
  ({ initialValue: _previous, ...previous }, { initialValue: _next, ...next }) =>
    shallow(previous, next)
)

function NativePromptEditor({
  scopeKey,
  positionTarget,
  imageRow = NO_IMAGES,
  inputRef,
  isComposing = NOT_COMPOSING,
  initialValue,
  disabled,
  placeholder,
  sideChat = false,
  onChange,
  onSelect,
  className,
  ...events
}: NativeChatPromptEditorProps): React.JSX.Element {
  const { textPositions, snapshot, initialContent } = useNativeChatPromptOpeningState(
    scopeKey,
    initialValue
  )
  const adopted = useRef(snapshot)
  useLayoutEffect(() => {
    adopted.current = snapshot
  }, [snapshot])
  const spellcheck = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerSpellcheck !== false
  )
  const claimSelection = () => {
    selection.claim()
    const position = adopted.current && nativeChatDraftPositions.get(adopted.current)
    if (position && position.at !== 'start' && position.target === positionTarget) {
      position.pending = false
    }
  }
  const addedSlice = useMemo(() => nativeChatAddedSliceProps(scopeKey), [scopeKey])
  const { editor, historyPaths, selection } = useNativeChatComposerEditor(scopeKey ?? '', {
    extensions: [
      ...nativeChatPromptExtensions(),
      // A disabled box still says why it is disabled, as the plain text box's placeholder does.
      Placeholder.configure({
        placeholder: ({ editor }) => {
          // The live placeholder, not the aria-label: a caller may name the box apart from its hint.
          const attributes = editor.options.editorProps?.attributes
          return typeof attributes === 'object' ? (attributes['data-placeholder-text'] ?? '') : ''
        },
        showOnlyWhenEditable: false
      })
    ],
    content: initialContent,
    editable: !disabled,
    editorProps: {
      attributes: {
        'data-native-chat-prompt-editor': 'true',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': placeholder,
        'data-placeholder-text': placeholder,
        spellcheck: spellcheck ? 'true' : 'false',
        // Chromium on macOS still applies system text replacements under spellcheck=false; autocorrect=off stops them.
        ...(spellcheck ? {} : { autocorrect: 'off', autocapitalize: 'off' }),
        class: `${className ?? ''} whitespace-pre-wrap break-words [&_p]:m-0 [&_p.is-editor-empty:only-child]:before:content-[attr(data-placeholder)] [&_p.is-editor-empty:only-child]:before:text-chat-foreground-faint [&_p.is-editor-empty:only-child]:before:float-start [&_p.is-editor-empty:only-child]:before:h-0 [&_p.is-editor-empty:only-child]:before:pointer-events-none`,
        // An absent value drops the attribute; ProseMirror would write "undefined".
        ...Object.fromEntries(
          Object.entries(events).filter(
            ([key, value]) => key.startsWith('aria-') && value !== undefined
          )
        )
      },
      // Where the user put the caret, for Add to chat: a click (even on the restored caret) or a key in the editor.
      handleDOMEvents: {
        mousedown: () => {
          selection.markPlacedByUser()
          return false
        },
        keydown: (_view, event) => {
          // Leaving the box or holding a modifier moves no caret.
          if (!['Tab', 'Escape', 'Shift', 'Meta', 'Control', 'Alt'].includes(event.key)) {
            selection.markPlacedByUser()
          }
          return false
        }
      },
      // Clipboard input is read as plain text, as a draft is: a bot's token in it becomes its pill.
      handlePaste: (view, event) => {
        if (event.defaultPrevented) {
          return true
        }
        const text = event.clipboardData?.getData('text/plain')
        if (text == null) {
          return addedSlice.settlePaste(true)
        }
        addedSlice.settlePaste(false)
        if (isNativeChatComposerEditorDisposed(editor)) {
          return false
        }
        const content = editor.schema.nodeFromJSON(
          promptTextContent(stripNativeChatAddedText(scopeKey, toLfPastedText(text)))
        )
        if (!content) {
          return false
        }
        pastePromptContent(view, content)
        return true
      },
      transformPasted: addedSlice.transformPasted,
      handleDrop: addedSlice.handleDrop,
      clipboardTextSerializer: (slice) =>
        resolveNativeChatPastedText(
          scopeKey ?? '',
          slice.content.textBetween(0, slice.content.size, '\n', promptLeafText),
          true
        )
    },
    onTransaction: ({ editor: current, transaction, appendedTransactions }, history) => {
      textPositions.apply([transaction, ...appendedTransactions])
      if (
        !transaction.getMeta('preventUpdate') &&
        (transaction.docChanged || transaction.selectionSet)
      ) {
        claimSelection()
      }
      const pastedTextFiles = transaction.docChanged
        ? history(current.state.doc, transaction.docs)
        : undefined
      // Remote/late draft adoption is already saved; only this window’s edits should persist their document and skill chips.
      if (
        scopeKey &&
        transaction.docChanged &&
        (!transaction.getMeta('preventUpdate') || hasUnsavedNativeChatComposerDraftChange(scopeKey))
      ) {
        writeNativeChatDraftDocument(
          scopeKey,
          promptText(current.state.doc),
          withSideChatPillsAsText(current.getJSON()),
          pastedTextFiles
        )
      }
    },
    onUpdate: () => {
      if (inputRef.current) {
        onChange(inputRef.current)
      }
    },
    onSelectionUpdate: () => {
      if (inputRef.current) {
        onSelect(inputRef.current)
      }
    }
  })

  const applyPosition = useCallback(
    (previousRange?: { from: number; to: number }) => {
      const position = adopted.current && nativeChatDraftPositions.get(adopted.current)
      if (
        isNativeChatComposerEditorDisposed(editor) ||
        !position?.pending ||
        selection.hasApplied(position) ||
        (position.at !== 'start' && position.target !== positionTarget)
      ) {
        return
      }
      if (selection.isUserOwned()) {
        if (position.at !== 'start') {
          position.pending = false
        } else if (previousRange) {
          editor.commands.setTextSelection({
            from: promptTextPosition(editor.state.doc, previousRange.from),
            to: promptTextPosition(editor.state.doc, previousRange.to)
          })
        }
        return
      }
      selection.markApplied(position)
      editor.view.dispatch(
        editor.state.tr
          .setSelection(
            position.at === 'selection'
              ? TextSelection.create(
                  editor.state.doc,
                  promptTextPosition(editor.state.doc, position.from),
                  promptTextPosition(editor.state.doc, position.to)
                )
              : position.at === 'end'
                ? TextSelection.atEnd(editor.state.doc)
                : TextSelection.atStart(editor.state.doc)
          )
          .setMeta('preventUpdate', true)
      )
      if (position.at !== 'start') {
        position.pending = false
      }
    },
    [editor, positionTarget, selection]
  )
  useLayoutEffect(() => applyPosition(), [applyPosition])

  useLayoutEffect(() => {
    if (!editor || !scopeKey) {
      return
    }
    const capture = () =>
      !isNativeChatComposerEditorDisposed(editor) && historyPaths(editor.state.doc)
    capture()
    return subscribeToNativeChatComposerDraft(scopeKey, capture)
  }, [editor, scopeKey, historyPaths])

  useLayoutEffect(() => syncEditorEditable(editor, !disabled), [disabled, editor])
  useLayoutEffect(
    () =>
      !isNativeChatComposerEditorDisposed(editor) ? syncSideChatPill(editor, sideChat) : undefined,
    [editor, sideChat]
  )

  const input = useMemo<NativeChatComposerInput | null>(
    () =>
      editor
        ? createNativeChatPromptInput({
            editor,
            scopeKey,
            adopted,
            applyPosition,
            textPositions,
            hasUserCaret: () => selection.isPlacedByUser()
          })
        : null,
    [editor, scopeKey, applyPosition, textPositions, selection]
  )
  useNativeChatPromptEditorHandle(inputRef, editor, input)
  const languagePicker = useNativeChatComposerMarkdown(editor)
  useNativeChatComposerMount(scopeKey ?? '', input, isComposing, disabled)

  return (
    <NativeChatPastedTextScopeProvider value={scopeKey ?? ''}>
      <NativeChatImageRowProvider value={imageRow}>
        <NativeChatComposerEditorView editor={editor} />
        {languagePicker}
        <EditorContent
          editor={editor}
          {...events}
          onCompositionStartCapture={claimSelection}
          data-disabled={disabled || undefined}
          className="data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
        />
      </NativeChatImageRowProvider>
    </NativeChatPastedTextScopeProvider>
  )
}
