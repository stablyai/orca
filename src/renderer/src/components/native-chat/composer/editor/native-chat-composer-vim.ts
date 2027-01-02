import { closeHistory, redo, undo } from '@tiptap/pm/history'
import type { Fragment, Node, Slice } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

export type ComposerVimMode = 'INSERT' | 'NORMAL' | 'VISUAL'
export const nativeChatVimPutMeta = 'nativeChatVimPut'
type Register = { line: Node } | { text: Slice }

let graphemes: Intl.Segmenter | undefined

// Immutable paragraphs can reuse grapheme boundaries across motions. Each pill is one position.
const characters = new WeakMap<Node, { index: number; kind: string }[]>()

function lineCharacters(line: Node): { index: number; kind: string }[] {
  const cached = characters.get(line)
  if (cached) {
    return cached
  }
  const segmenter = (graphemes ??= new Intl.Segmenter('und', { granularity: 'grapheme' }))
  const chars: { index: number; kind: string }[] = []
  let text = ''
  let start = 0
  const flushText = () => {
    for (const { index, segment } of segmenter.segment(text)) {
      const kind = /\s/u.test(segment)
        ? 'space'
        : /[\p{L}\p{N}_]/u.test(segment)
          ? 'word'
          : 'punctuation'
      chars.push({ index: start + index, kind })
    }
    text = ''
  }
  line.forEach((node, offset) => {
    if (node.isText) {
      text += node.text
    } else {
      flushText()
      chars.push({ index: offset, kind: 'punctuation' })
      start = offset + node.nodeSize
    }
  })
  flushText()
  characters.set(line, chars)
  return chars
}

function lineAt(doc: Node, pos: number, retreat = false) {
  const resolved = doc.resolve(pos)
  const at = resolved.parent.inlineContent ? resolved : TextSelection.near(resolved).$head
  const start = at.start()
  const end = at.end()
  const chars = lineCharacters(at.parent)
  const offset = at.parentOffset - Number(retreat)
  const last = Math.max(0, chars.length - 1)
  const column = Math.max(
    0,
    chars.findLastIndex((char) => char.index <= offset)
  )
  return {
    start,
    end,
    column,
    last,
    chars,
    node: at.parent,
    cursor: start + (chars[column]?.index ?? 0),
    position: (index: number) => start + (chars[Math.max(0, Math.min(index, last))]?.index ?? 0),
    after: start + (chars[column + 1]?.index ?? at.parent.content.size)
  }
}

type Line = ReturnType<typeof lineAt>

function nextWord(line: Line): number {
  const { chars, column } = line
  let i = column
  while (chars[i] && chars[i].kind === chars[column].kind) {
    i++
  }
  while (chars[i]?.kind === 'space') {
    i++
  }
  return chars[i] ? line.start + chars[i].index : line.end
}

function motion(doc: Node, line: Line, key: string, column: number): number | undefined {
  switch (key) {
    case '0':
      return line.start
    case '$':
      return line.position(line.last)
    case 'h':
      return line.position(line.column - 1)
    case 'l':
      return line.position(line.column + 1)
    case 'j':
      return line.end < doc.content.size - 1
        ? lineAt(doc, line.end + 2).position(column)
        : line.position(line.column)
    case 'k':
      return line.start > 1
        ? lineAt(doc, line.start - 2).position(column)
        : line.position(line.column)
    case 'w': {
      const next = nextWord(line)
      if (next < line.end) {
        return next
      }
      while (line.end < doc.content.size - 1) {
        line = lineAt(doc, line.end + 2)
        if (!line.chars.length) {
          return line.start
        }
        const first = line.chars.find((char) => char.kind !== 'space')
        if (first) {
          return line.start + first.index
        }
      }
      return line.position(line.last)
    }
    case 'b': {
      let i = line.column - 1
      for (;;) {
        while (line.chars[i]?.kind === 'space') {
          i--
        }
        if (i >= 0) {
          while (i > 0 && line.chars[i - 1].kind === line.chars[i].kind) {
            i--
          }
          return line.position(i)
        }
        if (line.start === 1) {
          return line.start
        }
        line = lineAt(doc, line.start - 2)
        if (!line.chars.length) {
          return line.start
        }
        i = line.last
      }
    }
    default:
      return undefined
  }
}

function select(view: EditorView, tr: Transaction, anchor: number, head = anchor): void {
  if (tr.docChanged) {
    closeHistory(tr).setTime(0)
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, anchor, head)).scrollIntoView())
}

function historyCursor(tr: Transaction, undoing: boolean): number {
  let position = tr.selection.from
  // After redo, ProseMirror can bookmark the end of a deletion instead of the first restored character.
  if (undoing && tr.selection.empty && tr.steps.length === 1) {
    tr.mapping.maps[0].forEach((from, to, start, end) => {
      if (from === to && position === end) {
        position = start
      }
    })
  }
  return lineAt(tr.doc, position).cursor
}

export class NativeChatComposerVim {
  private stateRevision = 0
  private mode: ComposerVimMode = 'INSERT'
  private pending: 'd' | 'y' | undefined
  private column: number | undefined
  private register: Register | undefined
  private visualBreakEnd: number | undefined
  private sentDocument: Node | undefined

  constructor(private readonly onMode: (mode: ComposerVimMode) => void) {}

  private change(mode: ComposerVimMode): void {
    this.mode = mode
    this.visualBreakEnd = undefined
    this.onMode(mode)
  }

  get revision(): number {
    return this.stateRevision
  }

  get registerSnapshot(): { id: object; content: Fragment } | undefined {
    const register = this.register
    return (
      register && {
        id: register,
        content: 'line' in register ? register.line.content : register.text.content
      }
    )
  }

  reset(): void {
    this.register = undefined
    this.enterInsert()
  }

  acceptSend(document: Node | undefined, revision = this.revision): void {
    this.sentDocument = document
    if (this.revision === revision) {
      this.enterInsert()
    }
  }

  takeSentDocument(document: Node): boolean {
    const matches = document === this.sentDocument
    this.sentDocument = undefined
    return matches
  }

  private enterInsert(): void {
    this.stateRevision++
    this.pending = undefined
    this.column = undefined
    this.change('INSERT')
  }

  handle(view: EditorView, event: KeyboardEvent): boolean {
    const { pending, column } = this
    const handled = this.handleKey(view, event)
    if (handled || this.pending !== pending || this.column !== column) {
      this.stateRevision++
    }
    return handled
  }

  private handleKey(view: EditorView, event: KeyboardEvent): boolean {
    const { key } = event
    if (this.mode === 'INSERT' && key !== 'Escape') {
      return false
    }
    const { doc, selection, tr } = view.state
    const pending = this.pending
    this.pending = undefined
    const column = this.column
    this.column = undefined
    const visual = this.mode === 'VISUAL'
    if (key === 'Escape') {
      if (this.mode === 'NORMAL' && !pending && !event.repeat) {
        return false
      }
    } else if (!event.metaKey && !event.altKey && (event.ctrlKey ? key === 'r' : key === 'u')) {
      this.change('NORMAL')
      const history = event.ctrlKey ? redo : undo
      const applied = history(view.state, (transaction) => {
        const cursor = historyCursor(transaction, history === undo)
        view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, cursor)))
      })
      if (!applied && visual) {
        select(view, tr, lineAt(doc, selection.from).cursor)
      }
      return true
    } else if (event.ctrlKey || event.metaKey || event.altKey) {
      return false
    } else if (key.length !== 1) {
      return key === 'Backspace' || key === 'Delete'
    }
    const forward = selection.head > selection.anchor
    // A selected newline ends in the following paragraph, but Vim's cursor stays on the blank line.
    const visualEnd =
      !selection.empty && selection.to === this.visualBreakEnd ? selection.to - 2 : selection.to
    const retreat = (visual && forward) || (this.mode === 'INSERT' && selection.empty)
    const line = lineAt(doc, forward ? visualEnd : selection.head, retreat)
    const { cursor } = line
    if (key === 'Escape' || (visual && key === 'v')) {
      this.change('NORMAL')
      select(view, closeHistory(tr), cursor)
    } else if (key === 'i' || key === 'a') {
      this.change('INSERT')
      select(view, tr, key === 'i' ? cursor : line.after)
    } else if (visual && (key === 'd' || key === 'y')) {
      this.change('NORMAL')
      const from = Math.max(1, selection.from)
      const to = Math.min(doc.content.size - 1, selection.to)
      this.register = { text: doc.slice(from, to) }
      if (key === 'd') {
        tr.delete(from, to)
      }
      select(view, tr, lineAt(tr.doc, from).cursor)
    } else if (pending && key === pending) {
      this.register = { line: line.node }
      if (key === 'd') {
        tr.delete(line.start - 1, line.end + 1)
        const next = Math.min(line.start, tr.doc.content.size - 1)
        select(view, tr, tr.doc.resolve(next).start())
      }
    } else if (pending === 'd' && key === 'w') {
      const end = nextWord(line)
      if (end > cursor) {
        this.register = { text: doc.slice(cursor, end) }
        tr.delete(cursor, end)
        select(view, tr, lineAt(tr.doc, cursor).cursor)
      }
    } else if (key === 'y' || key === 'd') {
      this.pending = key
    } else if (key === 'p' && this.register) {
      this.change('NORMAL')
      const register = this.register
      tr.setMeta(nativeChatVimPutMeta, register)
      const from = visual ? Math.max(1, selection.from) : line.after
      const to = visual ? Math.min(doc.content.size - 1, selection.to) : from
      if (visual) {
        this.register = { text: doc.slice(from, to) }
      }
      if ('line' in register) {
        if (!visual && doc.childCount === 1 && line.start === line.end) {
          select(view, tr.replaceWith(0, doc.content.size, register.line), 1)
          return true
        }
        if (visual) {
          tr.delete(from, to).split(from)
        }
        const at = (visual ? from : line.end) + 1
        select(view, tr.insert(at, register.line), at + 1)
      } else {
        tr.replace(from, to, register.text)
        const multiline = register.text.openStart > 0
        const pos = multiline ? from : from + register.text.size
        select(view, tr, lineAt(tr.doc, pos, !multiline).cursor)
      }
    } else {
      if (key === 'j' || key === 'k') {
        this.column = column ?? line.column
      }
      const dest = key === 'v' ? cursor : motion(doc, line, key, this.column ?? line.column)
      if (dest !== undefined) {
        if (key === 'v' || visual) {
          const origin = visual
            ? lineAt(doc, forward ? selection.anchor : visualEnd, !forward)
            : line
          this.change('VISUAL')
          const backward = dest < origin.cursor
          const last = backward ? origin : lineAt(doc, dest)
          if (last.start === last.end && last.end < doc.content.size - 1) {
            this.visualBreakEnd = last.end + 2
          }
          const after = this.visualBreakEnd ?? last.after
          if (backward) {
            select(view, tr, after, dest)
          } else {
            select(view, tr, origin.cursor, after)
          }
        } else {
          select(view, tr, dest)
        }
      }
    }
    return true
  }
}
