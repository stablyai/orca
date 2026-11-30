import { nativeChatCaretOnVisualEdge } from './native-chat-prompt-caret-edge'
import { insertAgentReferences } from './native-chat-agent-reference'
import {
  nativeChatDraftPositions,
  hasUnsavedNativeChatComposerDraftChange
} from '../../drafts/native-chat-composer-draft-memory'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'
import { resolveNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import { NativeChatPastedTextScopeProvider } from './native-chat-pasted-text-state'
import {
  readNativeChatDraftSnapshot,
  writeNativeChatDraftDocument
} from '../../drafts/native-chat-draft-views'
import { subscribeToNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'

import { closeHistory } from '@tiptap/pm/history'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { shallow } from 'zustand/shallow'
import { EditorContent } from '@tiptap/react'
import {
  NativeChatComposerEditorView,
  useNativeChatComposerEditor
} from './native-chat-composer-editor-owner'
import Placeholder from '@tiptap/extension-placeholder'
import {
  fileReferenceContent,
  insertPromptMention,
  NativeChatFileReference,
  NativeChatImageReference,
  promptLeafText,
  promptText,
  promptTextOffset,
  promptTextPosition
} from './native-chat-prompt-document'
import { openingPromptContent, promptTextContent } from './native-chat-prompt-document-text'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import type {
  NativeChatComposerInput,
  NativeChatPromptEditorProps
} from './native-chat-composer-input'
import { NativeChatImageRowProvider } from './NativeChatImageReferencePill'
import {
  pillLeadingSideChatCommand,
  sideChatEnabled,
  syncSideChatPill,
  withSideChatPillsAsText
} from './native-chat-side-chat-node'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { focusMountedNativeChatEditor, mountedEditorView } from './native-chat-mounted-editor-view'

import { useNativeChatComposerMount } from '../focus/native-chat-composer-mount'
import { useNativeChatPromptEditorHandle } from '../../native-chat-prompt-editor-handle'
import { useAppStore } from '@/store'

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
  const [textPositionState, setTextPositionState] = useState(() => ({
    scopeKey,
    tracking: createPromptTextPositionTracking()
  }))
  let textPositions = textPositionState.tracking
  if (textPositionState.scopeKey !== scopeKey) {
    textPositions = createPromptTextPositionTracking()
    setTextPositionState({ scopeKey, tracking: textPositions })
  }
  const adoptedScopeRef = useRef<string | undefined>(scopeKey)
  const adopted = useRef(readNativeChatDraftSnapshot(scopeKey, initialValue))
  const [openingContentState, setOpeningContentState] = useState(() => ({
    scopeKey,
    content: openingPromptContent(adopted.current?.document, initialValue)
  }))
  let initialContent = openingContentState.content
  if (adoptedScopeRef.current !== scopeKey || openingContentState.scopeKey !== scopeKey) {
    adoptedScopeRef.current = scopeKey
    adopted.current = readNativeChatDraftSnapshot(scopeKey, initialValue)
    initialContent = openingPromptContent(adopted.current?.document, initialValue)
    setOpeningContentState({ scopeKey, content: initialContent })
  }
  const spellcheck = useAppStore((s) => s.settings?.nativeChatComposerSpellcheck !== false)
  const claimSelection = () => {
    selection.claim()
    const position = adopted.current && nativeChatDraftPositions.get(adopted.current)
    if (position && position.at !== 'start' && position.target === positionTarget) {
      position.pending = false
    }
  }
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
        class: `${className ?? ''} whitespace-pre-wrap break-words [&_p]:m-0 [&_p.is-editor-empty:only-child]:before:content-[attr(data-placeholder)] [&_p.is-editor-empty:only-child]:before:text-chat-foreground-faint [&_p.is-editor-empty:only-child]:before:float-left [&_p.is-editor-empty:only-child]:before:h-0 [&_p.is-editor-empty:only-child]:before:pointer-events-none`,
        ...Object.fromEntries(Object.entries(events).filter(([key]) => key.startsWith('aria-')))
      },
      // Clipboard input is read as plain text, as a draft is: a bot's token in it becomes its pill.
      handlePaste: (view, event) => {
        if (event.defaultPrevented) {
          return true
        }
        const text = event.clipboardData?.getData('text/plain')
        if (text == null) {
          return false
        }
        const content = editor?.schema.nodeFromJSON(promptTextContent(toLfPastedText(text)))
        if (!content) {
          return false
        }
        view.dispatch(view.state.tr.replaceSelection(new Slice(content.content, 1, 1)))
        return true
      },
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
        !editor ||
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
    const capture = () => historyPaths(editor.state.doc)
    capture()
    return subscribeToNativeChatComposerDraft(scopeKey, capture)
  }, [editor, scopeKey, historyPaths])

  useLayoutEffect(() => editor?.setEditable(!disabled, false), [disabled, editor])
  useLayoutEffect(() => syncSideChatPill(editor, sideChat), [editor, sideChat])

  const input = useMemo<NativeChatComposerInput | null>(
    () =>
      editor
        ? {
            trackTextPosition: (offset, changed) =>
              textPositions.track(editor.state.doc, offset, changed),
            insertAgentReferences: (references) => insertAgentReferences(editor, references),
            insertText: (text) => {
              const content = editor.schema.nodeFromJSON(promptTextContent(text))
              editor.view.dispatch(
                editor.state.tr.replaceSelection(new Slice(content.content, 1, 1))
              )
            },
            get value() {
              return promptText(editor.state.doc)
            },
            set value(value: string) {
              const { doc } = editor.state
              const old = promptText(doc)
              if (old === value) {
                return
              }
              // A draft loaded or adopted whole keeps its skill chips: its stored document wins.
              const previousRange = {
                from: promptTextOffset(doc, editor.state.selection.from),
                to: promptTextOffset(doc, editor.state.selection.to)
              }
              adopted.current = readNativeChatDraftSnapshot(scopeKey, value)
              const stored = adopted.current?.document
              if (stored || !value) {
                editor.commands.setContent(openingPromptContent(stored, ''), { emitUpdate: false })
                syncSideChatPill(editor, sideChatEnabled(editor))
                applyPosition(previousRange)
                return
              }
              let start = 0
              while (start < old.length && start < value.length && old[start] === value[start]) {
                start++
              }
              let end = 0
              while (
                end < old.length - start &&
                end < value.length - start &&
                old[old.length - 1 - end] === value[value.length - 1 - end]
              ) {
                end++
              }
              // A text replacement intersecting an atom replaces its entire serialized token.
              const from = promptTextPosition(doc, start, 'before')
              const to = promptTextPosition(doc, old.length - end, 'after')
              start = promptTextOffset(doc, from)
              end = old.length - promptTextOffset(doc, to)
              const content = editor.schema.nodeFromJSON(
                promptTextContent(value.slice(start, value.length - end))
              )
              editor.commands.command(({ tr }) => {
                tr.replaceRange(from, to, new Slice(content.content, 1, 1))
                tr.setMeta('preventUpdate', true)
                return true
              })
              applyPosition(previousRange)
            },
            get disabled() {
              return !editor.isEditable
            },
            set disabled(value: boolean) {
              editor.setEditable(!value)
            },
            get selectionStart() {
              return promptTextOffset(editor.state.doc, editor.state.selection.from)
            },
            get selectionEnd() {
              return promptTextOffset(editor.state.doc, editor.state.selection.to)
            },
            focus: () => focusMountedNativeChatEditor(editor),
            contains: (node) => mountedEditorView(editor)?.dom.contains(node) === true,
            isCaretOnVisualEdge: (edge) => nativeChatCaretOnVisualEdge(editor, edge),
            select: () => {
              editor.commands.selectAll()
            },
            setSelectionRange: (from, to) => {
              const { doc } = editor.state
              editor.commands.setTextSelection({
                from: promptTextPosition(doc, from ?? 0),
                to: promptTextPosition(doc, to ?? 0)
              })
            },
            insertSkill: (from, to, token, path) => {
              const { doc } = editor.state
              const range = { from: promptTextPosition(doc, from), to: promptTextPosition(doc, to) }
              editor.view.dispatch(closeHistory(editor.state.tr))
              editor
                .chain()
                .insertContentAt(range, [
                  { type: 'nativeChatSkill', attrs: { token, path: path ?? '' } },
                  { type: 'text', text: ' ' }
                ])
                .run()
              editor.view.dispatch(closeHistory(editor.state.tr))
            },
            insertMention: (from, to, token, agent) =>
              insertPromptMention(editor, from, to, token, agent),
            pillSideChatCommand: () => {
              const tr = pillLeadingSideChatCommand(editor)
              if (tr) {
                editor.view.dispatch(closeHistory(tr))
              }
            },
            removeImageReferences: (attachmentId) => {
              const { tr } = editor.state
              editor.state.doc.descendants((node, position) => {
                if (
                  node.type.name === NativeChatImageReference.name &&
                  node.attrs.attachmentId === attachmentId
                ) {
                  // With the space inserted after it, so no gap is left where it sat.
                  const from = tr.mapping.map(position)
                  const to = from + node.nodeSize
                  tr.delete(from, tr.doc.textBetween(to, to + 1) === ' ' ? to + 1 : to)
                }
              })
              // Undo must not bring back a chip whose image is gone.
              if (tr.docChanged) {
                editor.view.dispatch(tr.setMeta('addToHistory', false))
              }
            },
            stagePastedText: (token) => {
              const pill = { type: NativeChatFileReference.name, attrs: { token } }
              editor.view.dispatch(closeHistory(editor.state.tr))
              editor.view.dispatch(
                editor.state.tr.replaceSelectionWith(editor.schema.nodeFromJSON(pill), false)
              )
              editor.view.dispatch(closeHistory(editor.state.tr))
            },
            insertFileReferences: (paths) => {
              editor.commands.insertContentAt(
                editor.state.selection.from,
                paths.flatMap((path) => [fileReferenceContent(path), { type: 'text', text: ' ' }])
              )
            }
          }
        : null,
    [editor, scopeKey, applyPosition, textPositions]
  )
  useNativeChatPromptEditorHandle(inputRef, editor, input)
  useNativeChatComposerMount(scopeKey ?? '', input, isComposing, disabled)

  return (
    <NativeChatPastedTextScopeProvider value={scopeKey ?? ''}>
      <NativeChatImageRowProvider value={imageRow}>
        <NativeChatComposerEditorView editor={editor} />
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
