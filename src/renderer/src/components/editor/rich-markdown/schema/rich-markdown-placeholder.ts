import { Extension, isNodeEmpty, type Editor } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { translate } from '@/i18n/i18n'

type RichMarkdownPlaceholderOptions = {
  placeholder: string | ((node: ProseMirrorNode, parent: ProseMirrorNode | null) => string)
  pageTitleMode?: boolean
}
type PlaceholderState = {
  pageTitleMode: boolean
  promotePending: boolean
  promoteComposition: unknown
  promoteTime: number | undefined
  decos: DecorationSet
}

const placeholderKey = new PluginKey<PlaceholderState>('richMarkdownPlaceholder')
const isEmptyP = (n?: ProseMirrorNode | null) =>
  n?.type.name === 'paragraph' && n.content.size === 0
const isWhitespaceOnlyText = (n?: ProseMirrorNode | null): boolean => {
  if (!n) {
    return false
  }
  if (n.content.size === 0) {
    return true
  }
  let allWhitespaceText = true
  n.forEach((child) => {
    if (!child.isText || (child.text ?? '').trim().length > 0) {
      allWhitespaceText = false
    }
  })
  return allWhitespaceText
}
const isWhitespaceOnlyP = (n?: ProseMirrorNode | null): boolean =>
  n?.type.name === 'paragraph' && isWhitespaceOnlyText(n)
const isH1 = (n?: ProseMirrorNode | null) => n?.type.name === 'heading' && n.attrs.level === 1
const isTitleNode = (n?: ProseMirrorNode | null, pending = false) =>
  isH1(n) || isWhitespaceOnlyP(n) || (pending && n?.type.name === 'paragraph')
const emptySecond = (doc: ProseMirrorNode) =>
  doc.childCount === 2 && isEmptyP(doc.child(1)) ? doc.child(1) : null
const nodeDeco = (from: number, to: number, cls: string, hint?: string) =>
  Decoration.node(from, to, hint ? { class: cls, 'data-placeholder': hint } : { class: cls })

function leadingWhitespaceSize(node: ProseMirrorNode): number {
  let size = 0
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i)
    if (!child.isText) {
      break
    }
    const text = child.text ?? ''
    const match = /^\s+/.exec(text)
    if (!match) {
      break
    }
    size += match[0].length
    if (match[0].length < text.length) {
      break
    }
  }
  return size
}

// Let `/` open the slash menu and `#` trigger TipTap's heading rule without literal `#` in H1.
function promoteTitleTr(state: EditorState) {
  const h = state.schema.nodes.heading
  const first = state.doc.firstChild
  const text = first?.type.name === 'paragraph' ? first.textContent.trim() : ''
  if (!h || !first || !text || text.startsWith('/') || /^#{1,6}$/.test(text)) {
    return null
  }
  const tr = state.tr.setNodeMarkup(0, h, { level: 1 })
  const lead = leadingWhitespaceSize(first)
  return lead > 0 ? tr.delete(1, 1 + lead) : tr
}

export const isEmptyPageTitleSlot = (n?: ProseMirrorNode | null) =>
  isWhitespaceOnlyP(n) || (isH1(n) && isWhitespaceOnlyText(n))

const BODY_HINT_KEY = 'auto.components.editor.RichMarkdownEditor.placeholder' as const
const BODY_HINT_FALLBACK = 'Write markdown… Type / for blocks.'

export const isEmptyPageBodyForStarters = (doc: ProseMirrorNode, state?: EditorState): boolean =>
  (doc.childCount === 1 || (doc.childCount === 2 && isEmptyP(doc.child(1)))) &&
  isTitleNode(doc.firstChild, Boolean(state && placeholderKey.getState(state)?.promotePending))

export function getPageTitleSerializationSlice(state: EditorState, endPos: number) {
  const first = placeholderKey.getState(state)?.pageTitleMode ? state.doc.firstChild : null
  const body = first ? emptySecond(state.doc) : null
  const onlyBody = Boolean(first && body && first.nodeSize + body.nodeSize === endPos)
  if (!first) {
    return null
  }
  return isEmptyPageTitleSlot(first)
    ? first.nodeSize >= endPos || onlyBody
      ? { start: 0, end: 0, empty: true }
      : { start: first.nodeSize, end: endPos, empty: false }
    : isH1(first) && onlyBody
      ? { start: 0, end: first.nodeSize, empty: false }
      : null
}

export function handleRichMarkdownPageTitleEnter(editor: Editor): boolean {
  const { state, view } = editor
  const { selection: s, doc } = state
  const first = doc.firstChild
  const body = emptySecond(doc)
  const p = !body && isEmptyP(first) ? state.schema.nodes.paragraph?.createAndFill() : null
  const atEnd =
    s.empty &&
    s.$from.depth === 1 &&
    s.$from.index(0) === 0 &&
    s.$from.parentOffset === first?.content.size
  // Preserve normal mid-heading split when the caret is not at the end of the title.
  if (
    !placeholderKey.getState(state)?.pageTitleMode ||
    !atEnd ||
    !isTitleNode(first) ||
    (!body && !p)
  ) {
    return false
  }
  const tr = p ? state.tr.insert(first!.nodeSize, p) : state.tr
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, first!.nodeSize + 1)).scrollIntoView())
  return true
}

function addPageTitleDecorations(state: EditorState, pending: boolean, out: Decoration[]): number {
  const { doc, selection: s } = state
  const first = doc.firstChild
  if (!first || !isTitleNode(first, pending)) {
    return 0
  }
  const empty = first.content.size === 0
  const tHint = empty ? translate('editor.richMarkdown.page.titlePlaceholder', 'Untitled page') : ''
  out.push(nodeDeco(0, first.nodeSize, empty ? 'is-page-title is-empty' : 'is-page-title', tHint))
  const body = emptySecond(doc)
  if (body) {
    const pos = first.nodeSize
    const inBody = s.empty && s.from >= pos && s.from <= pos + body.nodeSize
    const bCls = inBody ? 'is-body-empty is-caret' : 'is-body-empty'
    const hint = inBody ? translate(BODY_HINT_KEY, BODY_HINT_FALLBACK) : ''
    out.push(nodeDeco(pos, pos + body.nodeSize, bCls, hint))
    return pos + body.nodeSize
  }
  return first.nodeSize
}

// TipTap's nested placeholder maps old decorations, which can throw and leave undo stuck for good.
export const RichMarkdownPlaceholder = Extension.create<RichMarkdownPlaceholderOptions>({
  name: 'placeholder',
  addOptions() {
    return { placeholder: '', pageTitleMode: false }
  },
  addProseMirrorPlugins() {
    const { editor, options } = this
    const pageTitleMode = options.pageTitleMode === true

    const decorateCaretBlock = (state: EditorState, pending: boolean): DecorationSet => {
      const { doc, selection } = state
      const from = Math.max(0, selection.anchor - 1)
      const to = Math.min(doc.content.size, selection.anchor + 1)
      const decorations: Decoration[] = []
      const ownedEnd = pageTitleMode ? addPageTitleDecorations(state, pending, decorations) : 0
      doc.nodesBetween(from, to, (node, pos, parent) => {
        if (!node.isTextblock || !isNodeEmpty(node) || pos < ownedEnd) {
          return
        }
        const { placeholder } = options
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            class: editor.isEmpty ? 'is-empty is-editor-empty' : 'is-empty',
            'data-placeholder':
              typeof placeholder === 'function' ? placeholder(node, parent) : placeholder
          })
        )
      })
      return DecorationSet.create(doc, decorations)
    }

    return [
      new Plugin<PlaceholderState>({
        key: placeholderKey,
        state: {
          init: (_, s) => ({
            pageTitleMode,
            promotePending: false,
            promoteComposition: undefined,
            promoteTime: undefined,
            decos: decorateCaretBlock(s, false)
          }),
          apply: (tr, prev, oldState, state) => {
            if (tr.getMeta(placeholderKey) === 'clearPending') {
              return prev.promotePending
                ? {
                    pageTitleMode,
                    promotePending: false,
                    promoteComposition: undefined,
                    promoteTime: undefined,
                    decos: decorateCaretBlock(state, false)
                  }
                : prev
            }
            const first = state.doc.firstChild
            const compMeta = tr.getMeta('composition')
            const comp = Boolean(compMeta || editor.view?.composing)
            const pending =
              pageTitleMode && tr.docChanged
                ? first?.type.name === 'paragraph' && first.content.size > 0
                  ? (prev.promotePending && comp) ||
                    (isWhitespaceOnlyP(oldState.doc.firstChild) && comp)
                  : false
                : prev.promotePending
            const promoteComposition = pending
              ? compMeta !== undefined
                ? compMeta
                : prev.promoteComposition
              : undefined
            const promoteTime = pending ? (tr.docChanged ? tr.time : prev.promoteTime) : undefined
            return tr.docChanged ||
              tr.selectionSet ||
              pending !== prev.promotePending ||
              promoteComposition !== prev.promoteComposition ||
              promoteTime !== prev.promoteTime
              ? {
                  pageTitleMode,
                  promotePending: pending,
                  promoteComposition,
                  promoteTime,
                  decos: decorateCaretBlock(state, pending)
                }
              : prev
          }
        },
        appendTransaction: pageTitleMode
          ? (trs, oldState, newState) =>
              !editor.view?.composing &&
              isWhitespaceOnlyP(oldState.doc.firstChild) &&
              !trs.some((t) => Boolean(t.getMeta('composition'))) &&
              trs.some(
                (t) =>
                  t.docChanged &&
                  !isHistoryTransaction(t) &&
                  t.getMeta('addToHistory') !== false &&
                  !t.getMeta('preventUpdate')
              )
                ? promoteTitleTr(newState)
                : null
          : undefined,
        props: {
          decorations: (s) =>
            editor.isEditable
              ? (placeholderKey.getState(s)?.decos ?? DecorationSet.empty)
              : DecorationSet.empty,
          handleDOMEvents: pageTitleMode
            ? {
                compositionend: (view) => {
                  const s = view.state
                  const ps = placeholderKey.getState(s)
                  if (!ps?.promotePending) {
                    return false
                  }
                  const tr = promoteTitleTr(s)
                  if (tr) {
                    // Tag with the composition id so history groups promotion with the composed text even after >500ms.
                    if (ps.promoteComposition !== undefined) {
                      tr.setMeta('composition', ps.promoteComposition)
                    } else if (ps.promoteTime !== undefined) {
                      tr.setTime(ps.promoteTime)
                    }
                    view.dispatch(tr)
                  } else {
                    view.dispatch(s.tr.setMeta(placeholderKey, 'clearPending'))
                  }
                  return false
                }
              }
            : undefined
        }
      })
    ]
  }
})
