import { Editor, type EditorOptions } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import {
  ephemeralDrafts,
  isNativeChatEditDraft
} from '../../drafts/native-chat-composer-draft-memory'
import type { NativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-storage'
import { createNativeChatPastedTextHistory } from './native-chat-pasted-text-history'
import { mountedEditorView } from './native-chat-mounted-editor-view'
import { promptTextOffset, promptTextPosition } from './native-chat-prompt-document'

const MAIN_COMPOSER_SLOT_KEY = '__main__'

type HistoryPaths = ReturnType<typeof createNativeChatPastedTextHistory>
type Options = Omit<Partial<EditorOptions>, 'onTransaction'> & {
  onTransaction?: (
    event: Parameters<EditorOptions['onTransaction']>[0],
    historyPaths: HistoryPaths
  ) => void
}
type OwnedEditor = {
  scope: string
  editor: Editor
  historyPaths: HistoryPaths
  selection: EditorSelection
  options: Options
  swapping: boolean
  release: () => void
}

class EditorSelection {
  private userOwned = false
  private appliedPosition: unknown
  claim(): void {
    this.userOwned = true
  }
  isUserOwned(): boolean {
    return this.userOwned
  }
  hasApplied(position: unknown): boolean {
    return this.appliedPosition === position
  }
  markApplied(position: unknown): void {
    this.appliedPosition = position
  }
}

// Tiptap reports an unmounted editor as destroyed too; only these may never mount a view again.
const disposedEditors = new WeakSet<Editor>()

/** True once `editor.destroy()` has run (unlike `editor.isDestroyed`, which is also true while unmounted). */
export function isNativeChatComposerEditorDisposed(editor: Editor | null | undefined): boolean {
  return !editor || disposedEditors.has(editor) || !editor.schema
}

// Text offsets, not document positions: a swapped-in draft is rebuilt with side-chat pills as text.
type SavedSelection = { anchor: number; head: number; selection: EditorSelection }
// Keyed by the draft the caret was left in, so a draft changed while hidden (a quote, a hand-back)
// gets no stale caret. Not in the owner: it unmounts whenever its group shows no chat.
const savedSelections = new WeakMap<NativeChatComposerDraft, SavedSelection>()

function saveSelection(entry: OwnedEditor): void {
  const draft = readNativeChatComposerDraft(entry.scope)
  if (draft.text) {
    const { doc, selection } = entry.editor.state
    savedSelections.set(draft, {
      anchor: promptTextOffset(doc, selection.anchor),
      head: promptTextOffset(doc, selection.head),
      selection: entry.selection
    })
  }
}

function restoredSelection(doc: ProseMirrorNode, saved: SavedSelection | undefined): Selection {
  if (!saved) {
    return Selection.atEnd(doc)
  }
  return TextSelection.between(
    doc.resolve(promptTextPosition(doc, saved.anchor)),
    doc.resolve(promptTextPosition(doc, saved.head))
  )
}

function selectRestored(editor: Editor, saved: SavedSelection | undefined): void {
  editor.commands.command(({ tr }) => {
    tr.setSelection(restoredSelection(tr.doc, saved))
    return true
  })
}

class ComposerEditors {
  private editors = new Map<string, OwnedEditor>()
  private generation = 0

  retain = (): (() => void) => {
    const generation = ++this.generation
    return () => {
      // StrictMode reconnects the owner before this disposal; Activity never disconnects it.
      queueMicrotask(() => {
        if (generation === this.generation) {
          for (const entry of this.editors.values()) {
            entry.release()
            if (!isNativeChatComposerEditorDisposed(entry.editor)) {
              saveSelection(entry)
              entry.editor.destroy()
            }
          }
          this.editors.clear()
        }
      })
    }
  }

  get(scope: string, options: Options): OwnedEditor {
    const slotKey = isNativeChatEditDraft(scope) ? scope : MAIN_COMPOSER_SLOT_KEY
    const existing = this.editors.get(slotKey)
    if (existing && !isNativeChatComposerEditorDisposed(existing.editor)) {
      existing.options = options
      if (existing.scope !== scope) {
        saveSelection(existing)
        const saved = savedSelections.get(readNativeChatComposerDraft(scope))
        existing.scope = scope
        existing.historyPaths = createNativeChatPastedTextHistory(scope)
        // A scope keeps its claim, so an applied draft position does not move a restored caret again.
        existing.selection = saved?.selection ?? new EditorSelection()
        const view = mountedEditorView(existing.editor)
        existing.swapping = true
        try {
          if (view && options.content && typeof options.content === 'object') {
            const nextDoc = existing.editor.schema.nodeFromJSON(options.content)
            view.updateState(
              EditorState.create({
                schema: existing.editor.schema,
                doc: nextDoc,
                plugins: existing.editor.state.plugins,
                selection: restoredSelection(nextDoc, saved)
              })
            )
          } else {
            existing.editor.commands.setContent(options.content ?? '', { emitUpdate: false })
            selectRestored(existing.editor, saved)
          }
        } finally {
          existing.swapping = false
        }
      }
      return existing
    }
    // Something outside the owner destroyed it; a composer that reappears gets a live one.
    existing?.release()
    const saved = savedSelections.get(readNativeChatComposerDraft(scope))
    const entry: OwnedEditor = {
      scope,
      options,
      swapping: false,
      release: () => {},
      historyPaths: createNativeChatPastedTextHistory(scope),
      selection: saved?.selection ?? new EditorSelection(),
      editor: new Editor({
        ...options,
        // A view exists only while its composer is shown; see NativeChatComposerEditorView.
        element: null,
        onTransaction: (event) => {
          if (!entry.swapping) {
            entry.options.onTransaction?.(event, entry.historyPaths)
          }
        },
        onUpdate: (...args) => {
          if (!entry.swapping) {
            entry.options.onUpdate?.(...args)
          }
        },
        onSelectionUpdate: (...args) => {
          if (!entry.swapping) {
            entry.options.onSelectionUpdate?.(...args)
          }
        }
      })
    }
    entry.editor.on('destroy', () => disposedEditors.add(entry.editor))
    entry.swapping = true
    try {
      selectRestored(entry.editor, saved)
    } finally {
      entry.swapping = false
    }
    this.editors.set(slotKey, entry)
    if (isNativeChatEditDraft(scope)) {
      entry.release = subscribeToNativeChatComposerDraft(scope, () => {
        if (!ephemeralDrafts.has(scope)) {
          this.editors.delete(slotKey)
          entry.release()
          if (!isNativeChatComposerEditorDisposed(entry.editor)) {
            entry.editor.destroy()
          }
        }
      })
    }
    return entry
  }
}

const ComposerEditorOwner = createContext<ComposerEditors | null>(null)

/** Gives the owned editor a view while shown; hidden, it keeps its state but no view or document listeners.
 *  Render before EditorContent so the view exists when EditorContent adopts it. */
export function NativeChatComposerEditorView({ editor }: { editor: Editor }): null {
  useLayoutEffect(() => {
    // One view per editor: Tiptap would replace a live view without destroying it.
    if (isNativeChatComposerEditorDisposed(editor) || !editor.isDestroyed) {
      return
    }
    editor.mount(document.createElement('div'))
    return () => {
      if (isNativeChatComposerEditorDisposed(editor)) {
        return
      }
      // Without its stylesheet handle, unmount skips a whole-page `.tiptap` query and leaves the
      // shared stylesheet in place; removing and re-adding it would restyle the page each switch.
      Reflect.set(editor, 'css', null)
      editor.unmount()
    }
  }, [editor])
  return null
}

/** The tab owns editors and their state; only a shown composer gives one a view. */
export function NativeChatComposerEditorOwner({ children }: { children: React.ReactNode }) {
  const [owner] = useState(() => new ComposerEditors())
  useEffect(() => owner.retain(), [owner])
  return <ComposerEditorOwner value={owner}>{children}</ComposerEditorOwner>
}

// An IME commit moves the caret, but ProseMirror reads it only on a later selectionchange; a props
// update before then would write the stale selection back over the commit (#66451).
function readCommittedSelection(view: EditorView): void {
  const domSelection = view.dom.ownerDocument.getSelection()
  const anchor = domSelection?.anchorNode
  const focus = domSelection?.focusNode
  if (
    !domSelection ||
    !anchor ||
    !focus ||
    !view.dom.contains(anchor) ||
    !view.dom.contains(focus)
  ) {
    return
  }
  const { doc } = view.state
  // Bias 1 matches ProseMirror's selectionFromDOM, so its later selectionchange read agrees.
  const selection = TextSelection.between(
    doc.resolve(view.posAtDOM(anchor, domSelection.anchorOffset, 1)),
    doc.resolve(view.posAtDOM(focus, domSelection.focusOffset, 1))
  )
  if (!selection.eq(view.state.selection)) {
    view.dispatch(view.state.tr.setSelection(selection))
  }
}

export function syncEditorEditable(editor: Editor | null, editable: boolean): void {
  if (editor && !isNativeChatComposerEditorDisposed(editor) && editor.isEditable !== editable) {
    editor.setEditable(editable, false)
  }
}

export function useNativeChatComposerEditor(
  scope: string,
  options: Options
): Pick<OwnedEditor, 'editor' | 'historyPaths' | 'selection'> {
  const owner = useContext(ComposerEditorOwner)
  const local = useMemo(() => ({ scope, editors: new ComposerEditors() }), [scope])
  const entry = (owner ?? local.editors).get(scope, options)
  useEffect(() => (owner ? undefined : local.editors.retain()), [local, owner])
  useLayoutEffect(() => {
    if (isNativeChatComposerEditorDisposed(entry.editor)) {
      return undefined
    }
    const view = mountedEditorView(entry.editor)
    if (view?.composing) {
      // Defer TipTap's setOptions/updateState until composition ends so Linux IBus/Fcitx5 preedit is not cut (#63011).
      const flush = (): void => {
        if (!isNativeChatComposerEditorDisposed(entry.editor) && !entry.editor.isDestroyed) {
          readCommittedSelection(view)
          entry.editor.setOptions({ editorProps: entry.options.editorProps })
        }
      }
      view.dom.addEventListener('compositionend', flush, { once: true })
      return () => view.dom.removeEventListener('compositionend', flush)
    }
    entry.editor.setOptions({ editorProps: entry.options.editorProps })
    return undefined
  })
  return entry
}
