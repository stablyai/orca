import { Extension, isNodeEmpty, type Editor } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { translate } from '@/i18n/i18n'

type RichMarkdownPlaceholderOptions = {
  placeholder: string | ((node: PMNode, parent: PMNode | null) => string)
  pageTitleMode?: boolean
}
type PromoteMeta = { comp?: unknown; time?: number }
type PState = { pageTitleMode: boolean; promote: PromoteMeta | null; decos: DecorationSet }

const placeholderKey = new PluginKey<PState>('richMarkdownPlaceholder')
const isEmptyP = (n?: PMNode | null) => n?.type.name === 'paragraph' && !n.content.size
const flatText = (n: PMNode) => n.textBetween(0, n.content.size, '\0', '\0')
const isWsText = (n?: PMNode | null) => Boolean(n && !flatText(n).trim())
const isWsP = (n?: PMNode | null) => n?.type.name === 'paragraph' && isWsText(n)
const isH1 = (n?: PMNode | null) => n?.type.name === 'heading' && n.attrs.level === 1
const isTitleNode = (n?: PMNode | null, pending = false) =>
  isH1(n) || isWsP(n) || (pending && n?.type.name === 'paragraph')
const emptySecond = (doc: PMNode) =>
  doc.childCount === 2 && isEmptyP(doc.child(1)) ? doc.child(1) : null
const nodeDeco = (from: number, to: number, cls: string, hint?: string) =>
  Decoration.node(from, to, hint ? { class: cls, 'data-placeholder': hint } : { class: cls })

function isPageTitleInput(previous: EditorState, next: EditorState): boolean {
  const { doc, selection } = previous
  const first = doc.firstChild
  if (first?.type.name !== 'paragraph') {
    return false
  }
  const prefix = flatText(first).trimStart()
  const edited = next.doc.firstChild
  return (
    !prefix ||
    (/^#{1,6}$/.test(prefix) &&
      edited?.type.name === 'paragraph' &&
      selection.empty &&
      selection.from === first.content.size + 1 &&
      doc.childCount === next.doc.childCount &&
      /^\s*#{1,6}[^\s#\0]/.test(flatText(edited)) &&
      doc.content.findDiffStart(next.doc.content) === selection.from)
  )
}

// Let `/` open the slash menu and `#` trigger TipTap's heading rule without literal `#` in H1.
function promoteTitleTr(state: EditorState, p?: PromoteMeta | null) {
  const h = state.schema.nodes.heading
  const first = state.doc.firstChild
  const text = first?.type.name === 'paragraph' ? first.textContent.trim() : ''
  if (!h || !first || !text || text.startsWith('/') || /^#{1,6}$/.test(text)) {
    return null
  }
  const lead = /^\s+/.exec(flatText(first))?.[0].length ?? 0
  const tr = state.tr.setNodeMarkup(0, h, { level: 1 })
  if (lead > 0) {
    tr.delete(1, 1 + lead)
  }
  return p?.comp !== undefined
    ? tr.setMeta('composition', p.comp)
    : p?.time !== undefined
      ? tr.setTime(p.time)
      : tr
}

export const isEmptyPageTitleSlot = (n?: PMNode | null) => isWsP(n) || (isH1(n) && isWsText(n))

export const isEmptyPageBodyForStarters = (doc: PMNode, state?: EditorState): boolean =>
  (doc.childCount === 1 || (doc.childCount === 2 && isEmptyP(doc.child(1)))) &&
  isTitleNode(doc.firstChild, Boolean(state && placeholderKey.getState(state)?.promote))

export function getPageTitleSerializationSlice(state: EditorState, endPos: number) {
  const first = placeholderKey.getState(state)?.pageTitleMode ? state.doc.firstChild : null
  const body = first ? emptySecond(state.doc) : null
  const onlyBody = Boolean(first && body && first.nodeSize + body.nodeSize === endPos)
  return !first
    ? null
    : isEmptyPageTitleSlot(first)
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
  const { $from } = s
  const first = doc.firstChild
  const body = emptySecond(doc)
  const p = !body && isEmptyP(first) ? state.schema.nodes.paragraph?.createAndFill() : null
  const atEnd =
    s.empty && $from.depth === 1 && !$from.index(0) && $from.parentOffset === first?.content.size
  const pageMode = placeholderKey.getState(state)?.pageTitleMode
  if (!pageMode || !atEnd || !isTitleNode(first) || (!body && !p)) {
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
  const empty = !first.content.size
  const tHint = empty ? translate('editor.richMarkdown.page.titlePlaceholder', 'Untitled page') : ''
  out.push(nodeDeco(0, first.nodeSize, empty ? 'is-page-title is-empty' : 'is-page-title', tHint))
  const body = emptySecond(doc)
  if (!body) {
    return first.nodeSize
  }
  const pos = first.nodeSize
  const end = pos + body.nodeSize
  const inBody = s.empty && s.from >= pos && s.from <= end
  const cls = inBody ? 'is-body-empty is-caret' : 'is-body-empty'
  const bHint = inBody
    ? translate(
        'auto.components.editor.RichMarkdownEditor.placeholder',
        'Write markdown… Type / for blocks.'
      )
    : ''
  out.push(nodeDeco(pos, end, cls, bHint))
  return end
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

    const mk = (s: EditorState, promote: PromoteMeta | null) => ({
      pageTitleMode,
      promote,
      decos: decorateCaretBlock(s, Boolean(promote))
    })

    return [
      new Plugin<PState>({
        key: placeholderKey,
        state: {
          init: (_, s) => mk(s, null),
          apply: (tr, prev, oldState, state) => {
            if (tr.getMeta(placeholderKey) === 'clearPending') {
              return prev.promote ? mk(state, null) : prev
            }
            const first = state.doc.firstChild
            const compMeta = tr.getMeta('composition')
            const prevP = prev.promote
            const keep =
              pageTitleMode && tr.docChanged
                ? first?.type.name === 'paragraph' &&
                  first.content.size > 0 &&
                  Boolean(compMeta || editor.view?.composing) &&
                  Boolean(prevP || isPageTitleInput(oldState, state))
                : Boolean(prevP)
            const promote = !keep
              ? null
              : tr.docChanged || compMeta !== undefined || !prevP
                ? { comp: compMeta ?? prevP?.comp, time: tr.docChanged ? tr.time : prevP?.time }
                : prevP
            return tr.docChanged || tr.selectionSet || promote !== prevP ? mk(state, promote) : prev
          }
        },
        appendTransaction: pageTitleMode
          ? (trs, oldState, newState) => {
              const oldP = placeholderKey.getState(oldState)?.promote
              const isEdit = (t: (typeof trs)[number]) =>
                t.docChanged &&
                !isHistoryTransaction(t) &&
                t.getMeta('addToHistory') !== false &&
                !t.getMeta('preventUpdate')
              return !editor.view?.composing &&
                (isPageTitleInput(oldState, newState) || Boolean(oldP)) &&
                !trs.some((t) => Boolean(t.getMeta('composition'))) &&
                trs.some(isEdit)
                ? promoteTitleTr(newState, oldP)
                : null
            }
          : undefined,
        props: {
          decorations: (s) =>
            editor.isEditable
              ? (placeholderKey.getState(s)?.decos ?? DecorationSet.empty)
              : DecorationSet.empty,
          handleDOMEvents: pageTitleMode
            ? {
                compositionend: (view) => {
                  // Wait two microtasks so ProseMirror's compositionend handler flushes pending DOM mutations first.
                  queueMicrotask(() =>
                    queueMicrotask(() => {
                      if (editor.isDestroyed || view.isDestroyed || view.composing) {
                        return
                      }
                      const p = placeholderKey.getState(view.state)?.promote
                      if (p) {
                        const clear = view.state.tr.setMeta(placeholderKey, 'clearPending')
                        view.dispatch(promoteTitleTr(view.state, p) ?? clear)
                      }
                    })
                  )
                  return false
                }
              }
            : undefined
        }
      })
    ]
  }
})
