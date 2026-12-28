import type { Editor, JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { Slice, type Node } from '@tiptap/pm/model'
import type { RefObject } from 'react'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { readNativeChatDraftSnapshot } from '@/store/native-chat/drafts/native-chat-draft-views'
import { insertAgentReferences } from './native-chat-agent-reference'
import { removePromptImages } from './native-chat-image-history'
import { isNativeChatComposerEditorDisposed } from './native-chat-composer-editor-owner'
import {
  attachmentOrder,
  attachmentPointsTouch,
  type AttachmentPoint
} from './native-chat-prompt-text-position'
import { insertPromptPills } from './native-chat-prompt-pill-move'
import type { AttachmentInsertion, NativeChatComposerInput } from './native-chat-composer-input'
import { focusMountedNativeChatEditor, mountedEditorView } from './native-chat-mounted-editor-view'
import { nativeChatCaretOnVisualEdge } from './native-chat-prompt-caret-edge'
import { positionPromptFileDrop } from './native-chat-prompt-pill-drag'
import {
  applyPromptTextChanges,
  fileReferenceContent,
  insertPromptMention,
  NativeChatFileReference,
  pastePromptContent,
  promptText,
  promptTextOffset,
  promptTextPosition
} from './native-chat-prompt-document'
import {
  FILE_REFERENCE_NODE,
  IMAGE_REFERENCE_NODE,
  literalPromptDocument,
  openingPromptContent,
  promptParagraphLines,
  promptTextContent
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { nativeChatPastedTextId } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  pillLeadingSideChatCommand,
  sideChatEnabled,
  syncSideChatPill,
  withSideChatPillsAsText
} from './native-chat-side-chat-node'
import type { useNativeChatPromptOpeningState } from './use-native-chat-prompt-opening-state'

type TextPositions = ReturnType<typeof useNativeChatPromptOpeningState>['textPositions']

type CreateNativeChatPromptInputArgs = {
  editor: Editor
  scopeKey: string | undefined
  adopted: RefObject<NativeChatComposerDraft | undefined>
  applyPosition: (previousRange?: { from: number; to: number }) => void
  textPositions: TextPositions
}

function replacePendingPastedAtom(
  editor: Editor,
  from: number,
  to: number,
  replacement: string,
  stored: JSONContent
): boolean {
  const atom = editor.state.doc.nodeAt(from)
  if (
    atom?.type.name !== FILE_REFERENCE_NODE ||
    from + atom.nodeSize !== to ||
    !nativeChatPastedTextId(String(atom.attrs.token ?? ''))
  ) {
    return false
  }
  const sliceDoc = editor.schema.nodeFromJSON(literalPromptDocument(replacement))
  const tr = editor.state.tr.replaceRange(from, to, new Slice(sliceDoc.content, 1, 1))
  const expected = editor.schema.nodeFromJSON(promptParagraphLines(stored))
  if (
    !tr.doc.eq(expected) &&
    !(
      sideChatEnabled(editor) &&
      editor.schema.nodeFromJSON(withSideChatPillsAsText(tr.doc.toJSON())).eq(expected)
    )
  ) {
    return false
  }
  const { selection } = editor.state
  if (selection instanceof TextSelection) {
    const anchor = tr.mapping.map(selection.anchor, selection.anchor === from ? -1 : 1)
    const head = tr.mapping.map(selection.head, selection.head === from ? -1 : 1)
    tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)))
  }
  editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false))
  return true
}

export function createNativeChatPromptInput({
  editor,
  scopeKey,
  adopted,
  applyPosition,
  textPositions
}: CreateNativeChatPromptInputArgs): NativeChatComposerInput {
  const whenLive =
    <Args extends unknown[]>(fn: (...args: Args) => void) =>
    (...args: Args): void => {
      if (!isNativeChatComposerEditorDisposed(editor)) {
        fn(...args)
      }
    }

  function inlinePosition(position: number): number {
    const at = editor.state.doc.resolve(position)
    return at.parent.inlineContent ? position : TextSelection.near(at).from
  }

  function capture(position: number, order?: number, index?: number): AttachmentInsertion {
    const entry = textPositions.capture(position, order, index)
    const { point } = entry
    const focused = document.activeElement
    let next = 0
    const active = () => entry.active() && !isNativeChatComposerEditorDisposed(editor)
    const insertion: AttachmentInsertion = {
      ...entry,
      active,
      focusIfUnchanged() {
        if (active() && document.activeElement === focused && !editor.isFocused) {
          focusMountedNativeChatEditor(editor)
        }
      },
      besideText(insert) {
        insertion.point.besideText = true
        try {
          insert()
        } finally {
          insertion.point.besideText = false
        }
      },
      reserve: () => (active() ? capture(point.position, point.order, next++) : insertion),
      image(id) {
        if (!active()) {
          return false
        }
        const { tr } = editor.state
        const at = inlinePosition(point.position)
        insertPromptPills(tr, at, [editor.schema.node(IMAGE_REFERENCE_NODE, { attachmentId: id })])
        editor.view.dispatch(closeHistory(tr.setMeta(attachmentOrder, [point])).setTime(0))
        return true
      },
      insert(paths, placements = [insertion], staged) {
        if (!placements.every((p) => p.active())) {
          return false
        }
        const { tr } = editor.state
        const points = placements.map((p) => p.point)
        // Neighbouring files go in as one step: every step maps every pending point.
        const runs: { last: AttachmentPoint; nodes: Node[] }[] = []
        for (const [i, path] of paths.entries()) {
          const at = points[i] ?? point
          let run = runs.at(-1)
          if (!run || !attachmentPointsTouch(run.last, at)) {
            run = { last: at, nodes: [] }
            runs.push(run)
          }
          run.last = at
          run.nodes.push(editor.schema.nodeFromJSON(fileReferenceContent(path, staged)))
        }
        // Insert right to left so every point still addresses the original document.
        runs.reverse()
        for (const { last, nodes } of runs) {
          insertPromptPills(tr, inlinePosition(last.position), nodes)
        }
        // Close both sides of this undo group without a second dispatch.
        editor.view.dispatch(
          closeHistory(
            tr.setMeta(
              attachmentOrder,
              runs.map(({ last }) => last)
            )
          ).setTime(0)
        )
        return true
      }
    }
    return insertion
  }
  const input: NativeChatComposerInput = {
    positionFileDrop: (event, cursor) => {
      const view = mountedEditorView(editor)
      return view ? positionPromptFileDrop(view, event, cursor) : undefined
    },
    captureInsertion: () =>
      isNativeChatComposerEditorDisposed(editor) ? undefined : capture(editor.state.selection.from),
    trackTextPosition: (offset, changed) =>
      isNativeChatComposerEditorDisposed(editor)
        ? () => {}
        : textPositions.track(editor.state.doc, offset, changed),
    insertAgentReferences: whenLive((references) => insertAgentReferences(editor, references)),
    // Pastes and dictation come through here; each undoes on its own.
    insertText: whenLive((text) =>
      pastePromptContent(editor.view, editor.schema.nodeFromJSON(promptTextContent(text)))
    ),
    clearValueAndResetUndoHistory: whenLive(() => {
      input.value = ''
      const { doc, selection, plugins } = editor.state
      editor.view.updateState(EditorState.create({ doc, selection, plugins }))
    }),
    get value() {
      return promptText(editor.state.doc)
    },
    set value(value: string) {
      if (isNativeChatComposerEditorDisposed(editor)) {
        return
      }
      const { doc } = editor.state
      const old = promptText(doc)
      if (old === value) {
        return
      }
      // A draft loaded or adopted whole keeps its skill chips: its stored document wins.
      // An empty box has no place to keep: its caret goes after the text.
      const previousRange = {
        from: old ? promptTextOffset(doc, editor.state.selection.from) : value.length,
        to: old ? promptTextOffset(doc, editor.state.selection.to) : value.length
      }
      adopted.current = readNativeChatDraftSnapshot(scopeKey, value)
      const stored = adopted.current?.document
      const adoptWhole = () => {
        editor.commands.setContent(openingPromptContent(stored, ''), { emitUpdate: false })
        syncSideChatPill(editor, sideChatEnabled(editor))
        applyPosition(previousRange)
      }
      if (!value || (stored && !old.includes('(orca-paste:'))) {
        adoptWhole()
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
      if (stored) {
        if (
          value.length >= start + end &&
          replacePendingPastedAtom(editor, from, to, value.slice(start, value.length - end), stored)
        ) {
          applyPosition(previousRange)
          return
        }
        adoptWhole()
        return
      }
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
      return isNativeChatComposerEditorDisposed(editor) || !editor.isEditable
    },
    set disabled(value: boolean) {
      if (!isNativeChatComposerEditorDisposed(editor)) {
        editor.setEditable(!value)
      }
    },
    get selectionStart() {
      return promptTextOffset(editor.state.doc, editor.state.selection.from)
    },
    get selectionEnd() {
      return promptTextOffset(editor.state.doc, editor.state.selection.to)
    },
    focus: () => focusMountedNativeChatEditor(editor),
    scrollCaretIntoView: () => {
      const view = mountedEditorView(editor)
      if (view?.hasFocus()) {
        view.dispatch(view.state.tr.scrollIntoView())
      }
    },
    contains: (node) => mountedEditorView(editor)?.dom.contains(node) === true,
    isCaretOnVisualEdge: (edge) => nativeChatCaretOnVisualEdge(editor, edge),
    select: whenLive(() => editor.commands.selectAll()),
    setSelectionRange: whenLive((from, to) => {
      const { doc } = editor.state
      editor.commands.setTextSelection({
        from: promptTextPosition(doc, from ?? 0),
        to: promptTextPosition(doc, to ?? 0)
      })
    }),
    applyTextEdit: (edit) =>
      isNativeChatComposerEditorDisposed(editor) ? false : applyPromptTextChanges(editor, edit),
    insertSkill: whenLive((from, to, token, path) => {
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
    }),
    insertMention: whenLive((from, to, token, agent, lead) =>
      insertPromptMention(editor, from, to, token, agent, lead)
    ),
    pillSideChatCommand: whenLive(() => {
      const tr = pillLeadingSideChatCommand(editor)
      if (tr) {
        editor.view.dispatch(closeHistory(tr))
      }
    }),
    removeImageReferences: whenLive((attachmentId) => {
      const tr = removePromptImages(editor.state, (id) => id === attachmentId)
      if (tr) {
        editor.view.dispatch(tr)
      }
    }),
    stagePastedText: whenLive((token) => {
      const pill = { type: NativeChatFileReference.name, attrs: { token } }
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.view.dispatch(
        editor.state.tr.replaceSelectionWith(editor.schema.nodeFromJSON(pill), false)
      )
      editor.view.dispatch(closeHistory(editor.state.tr))
    }),
    insertFileReferences: whenLive((paths, staged) => {
      editor.commands.insertContentAt(
        editor.state.selection.from,
        paths.flatMap((path) => [fileReferenceContent(path, staged), { type: 'text', text: ' ' }])
      )
    })
  }
  return input
}
