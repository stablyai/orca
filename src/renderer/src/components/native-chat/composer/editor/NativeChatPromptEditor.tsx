import { keepNativeChatStagedDraftForEdit } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import {
  nativeChatDraftPositions,
  hasUnsavedNativeChatComposerDraftChange
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { useNativeChatPromptOpeningState } from './use-native-chat-prompt-opening-state'
import { resolveNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import { NativeChatPastedTextScopeProvider } from './native-chat-pasted-text-state'
import {
  readNativeChatDraftSnapshot,
  writeNativeChatDraftDocument
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'

import { isHistoryTransaction } from '@tiptap/pm/history'
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { TextSelection } from '@tiptap/pm/state'
import { memo, use, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { shallow } from '@/store/shallow'
import { EditorContent } from '@tiptap/react'
import {
  isNativeChatComposerEditorDisposed,
  NativeChatComposerEditorView,
  syncEditorEditable,
  useNativeChatComposerEditor
} from './native-chat-composer-editor-owner'
import Placeholder from '@tiptap/extension-placeholder'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { NativeChatLaunchHostContext, NativeChatRoomContext } from '../../native-chat-room-context'
import { groupMentionSeparators } from '#shared/native-chat/input/composer/dom/group-mention-separators'
import {
  pastePromptContent,
  promptMentionContent,
  promptLeafText,
  promptText,
  promptTextPosition,
  promptTextPositions
} from './native-chat-prompt-document'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import type {
  NativeChatComposerInput,
  NativeChatPromptEditorProps
} from './native-chat-composer-input'
import { NativeChatImageRowProvider } from './NativeChatImageReferencePill'
import { syncSideChatPill } from './native-chat-side-chat-node'
import { syncSourcePill } from './native-chat-source-node'
import { withTokenPillsAsText } from './native-chat-token-pills'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { bindPromptPillDrag } from './native-chat-prompt-pill-drag'
import { discardRemovedImageReferences, ImageOrderStep } from './native-chat-image-history'
import { reorderNativeChatImages } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { mountedEditorView } from './native-chat-mounted-editor-view'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'

import { useNativeChatComposerMount } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import { useNativeChatComposerMarkdown } from './markdown/use-native-chat-composer-markdown'
import { useNativeChatPromptEditorHandle } from '../../native-chat-prompt-editor-handle'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatAddedSliceProps,
  stripNativeChatAddedText
} from '../controls/native-chat-hidden-characters'

const PENDING_IME_EDIT = 'pendingNativeChatImeEdit'
type DraftEdit = Parameters<typeof writeNativeChatDraftDocument>
const NO_IMAGES: readonly string[] = []
const NOT_COMPOSING = (): boolean => false

function publishEditorChange(
  input: NativeChatComposerInput | null,
  onChange: NativeChatPromptEditorProps['onChange'],
  pending?: DraftEdit
): void {
  const release = pending && keepNativeChatStagedDraftForEdit(currentDraftScope(pending[0]))
  try {
    if (pending) {
      writeNativeChatDraftDocument(...pending)
    }
    if (input) {
      onChange(input)
    }
  } finally {
    release?.()
  }
}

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
  linkedSource = null,
  onUnlinkSource,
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
    if (position && position.at !== 'loaded' && position.target === positionTarget) {
      position.pending = false
    }
  }
  const addedSlice = useMemo(() => nativeChatAddedSliceProps(scopeKey), [scopeKey])
  const launchHost = use(NativeChatLaunchHostContext)
  const readMentionHost = useLatestHandler(() => launchHost)
  const group = scopeKey?.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX)
  const room = group ? use(NativeChatRoomContext) : null
  const members = useLatestHandler(() => room?.mentions)
  const { editor, historyPaths, selection } = useNativeChatComposerEditor(scopeKey ?? '', {
    extensions: [
      ...nativeChatPromptExtensions(),
      ...(group
        ? [groupMentionSeparators({ promptText, promptTextPositions }, 'preventUpdate', members)]
        : []),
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
          promptMentionContent(
            stripNativeChatAddedText(scopeKey, toLfPastedText(text)),
            readMentionHost()
          )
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
      const [step] = transaction.steps
      if (scopeKey && step instanceof ImageOrderStep) {
        reorderNativeChatImages(scopeKey, step.after)
        return
      }
      textPositions.apply([transaction, ...appendedTransactions])
      const historyChange = isHistoryTransaction(transaction)
      if (scopeKey && historyChange) {
        // A separate, unrecorded transaction maps both history branches past the removed chips.
        const cleanup = discardRemovedImageReferences(current.state, transaction.before, scopeKey)
        if (cleanup) {
          current.view.dispatch(cleanup.setMeta('preventUpdate', true))
        }
      }
      const silent = transaction.getMeta('preventUpdate')
      if (!silent && (transaction.docChanged || transaction.selectionSet)) {
        claimSelection()
      }
      if (!transaction.docChanged) {
        return
      }
      const pastedTextFiles = history(current.state.doc, transaction.docs)
      if (!scopeKey || (silent && !hasUnsavedNativeChatComposerDraftChange(scopeKey))) {
        return
      }
      const text = promptText(current.state.doc)
      // A silent update can restore unsaved chips only for the stored text. IME settlement may show just a segment.
      if (silent && !readNativeChatDraftSnapshot(scopeKey, text)) {
        return
      }
      const edit: DraftEdit = [
        scopeKey,
        text,
        withTokenPillsAsText(current.getJSON()),
        pastedTextFiles,
        historyChange
      ]
      if (isComposing() && !readNativeChatDraftSnapshot(scopeKey, promptText(transaction.before))) {
        // Save the candidate only when onUpdate can rejoin its hidden return in the same step.
        transaction.setMeta(PENDING_IME_EDIT, edit)
      } else {
        writeNativeChatDraftDocument(...edit)
      }
    },
    onUpdate: ({ transaction }) =>
      publishEditorChange(inputRef.current, onChange, transaction.getMeta(PENDING_IME_EDIT)),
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
        (position.at !== 'loaded' && position.target !== positionTarget)
      ) {
        return
      }
      if (selection.isUserOwned()) {
        if (position.at !== 'loaded') {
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
              : TextSelection.atEnd(editor.state.doc)
          )
          .setMeta('preventUpdate', true)
      )
      if (position.at !== 'loaded') {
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
  const { announce, statusRegion } = useIsolatedStatusAnnouncement()
  useLayoutEffect(() => {
    const view = mountedEditorView(editor)
    return view ? bindPromptPillDrag(view, announce) : undefined
  }, [editor, scopeKey, announce])
  useLayoutEffect(
    () =>
      !isNativeChatComposerEditorDisposed(editor) ? syncSideChatPill(editor, sideChat) : undefined,
    [editor, sideChat]
  )
  useLayoutEffect(
    () =>
      !isNativeChatComposerEditorDisposed(editor)
        ? syncSourcePill(editor, linkedSource, onUnlinkSource ?? null)
        : undefined,
    [editor, linkedSource, onUnlinkSource]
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
            readMentionHost,
            hasUserCaret: () => selection.isPlacedByUser()
          })
        : null,
    [editor, scopeKey, applyPosition, textPositions, readMentionHost, selection]
  )
  useNativeChatPromptEditorHandle(inputRef, editor, input)
  const languagePicker = useNativeChatComposerMarkdown(editor)
  useNativeChatComposerMount(scopeKey ?? '', input, isComposing, disabled)

  return (
    <NativeChatPastedTextScopeProvider value={scopeKey ?? ''}>
      <NativeChatImageRowProvider value={imageRow}>
        <NativeChatComposerEditorView editor={editor} />
        {statusRegion}
        {languagePicker}
        <EditorContent
          editor={editor}
          {...events}
          // The textbox inside carries these; on this wrapper they would be announced twice.
          aria-label={undefined}
          aria-description={undefined}
          onCompositionStartCapture={claimSelection}
          data-disabled={disabled || undefined}
          className="relative has-[[data-drop-cursor]]:caret-transparent data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
        />
      </NativeChatImageRowProvider>
    </NativeChatPastedTextScopeProvider>
  )
}
