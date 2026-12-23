import { Extension, Node, type NodeViewRendererProps } from '@tiptap/core'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import { Slice, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import * as botMention from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-text'
import { NativeChatPromptPillKeys } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'
import {
  IMAGE_REFERENCE_NODE,
  imageMarker,
  imageMarkersAt,
  indexDraftLines,
  lineContent,
  mobilePromptDocument,
  promptLines,
  promptLinesIn,
  sameLine
} from './mobile-bot-prompt-lines'

export const DRAFT_SYNC = 'mobileDraftSync'
export { IMAGE_REFERENCE_NODE, imageMarkersAt, mobilePromptDocument, promptLines, promptLinesIn }

const leafText = (node: ProseMirrorNode): string =>
  node.type.name === botMention.BOT_MENTION_NODE
    ? botMention.botMentionText(node.attrs)
    : node.type.name === IMAGE_REFERENCE_NODE
      ? imageMarker(node.attrs.number)
      : (node.text ?? '')

export const { promptText, promptTextOffset, promptTextPosition } =
  createPromptTextMapping(leafText)

export const promptSliceText = (slice: Slice): string =>
  slice.content.textBetween(0, slice.content.size, '\n', leafText)

type Pill = {
  key: number
  kind: string
  dom: HTMLElement
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
}

const EMPTY_PILLS: readonly Pill[] = []

export function createBotPillViews() {
  const entries = new Map<number, Pill>()
  let snapshot: readonly Pill[] | null = EMPTY_PILLS
  const listeners = new Set<() => void>()
  let nextKey = 0
  let dirty = false
  let microtaskQueued = false

  const flush = () => {
    if (!dirty) {
      return
    }
    dirty = false
    listeners.forEach((fn) => fn())
  }
  const notify = () => {
    snapshot = null
    if (listeners.size === 0) {
      dirty = false
      return
    }
    dirty = true
    if (!microtaskQueued) {
      microtaskQueued = true
      queueMicrotask(() => {
        microtaskQueued = false
        flush()
      })
    }
  }
  const read = (): readonly Pill[] =>
    (snapshot ??= entries.size === 0 ? EMPTY_PILLS : Array.from(entries.values()))

  return {
    read,
    flush,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
        if (listeners.size === 0) {
          dirty = false
        }
      }
    },
    nodeView: ({ node }: Pick<NodeViewRendererProps, 'node'>) => {
      const dom = Object.assign(document.createElement('span'), { contentEditable: 'false' })
      const kind = node.type.name
      const isImage = kind === IMAGE_REFERENCE_NODE
      const syncDataset = (attrs: Readonly<Record<string, unknown>>) => {
        dom.dataset[isImage ? 'mobileImageReference' : 'mobileBotMention'] = String(
          isImage ? attrs.number : attrs.id
        )
      }
      syncDataset(node.attrs)
      const key = nextKey++
      let currentNode = node
      const patch = (change: Partial<Pill>) => {
        const current = entries.get(key)
        if (
          !current ||
          ((change.selected === undefined || change.selected === current.selected) &&
            (change.attrs === undefined || change.attrs === current.attrs))
        ) {
          return
        }
        entries.set(key, { ...current, ...change })
        notify()
      }
      entries.set(key, { key, kind, dom, attrs: node.attrs, selected: false })
      notify()
      return {
        dom,
        update: (next: ProseMirrorNode) => {
          if (next.type !== currentNode.type) {
            return false
          }
          if (
            next.attrs !== currentNode.attrs &&
            !(typeof next.sameMarkup === 'function' && next.sameMarkup(currentNode))
          ) {
            currentNode = next
            syncDataset(next.attrs)
            patch({ attrs: next.attrs })
          }
          return true
        },
        selectNode: () => patch({ selected: true }),
        deselectNode: () => patch({ selected: false }),
        ignoreMutation: () => true,
        destroy: () => void (entries.delete(key) && notify())
      }
    }
  }
}

type FieldState = { skill: string; locked: boolean }
export const fieldKey = new PluginKey<FieldState>('mobileFieldState')
const pillFlushKey = new PluginKey('mobilePillFlush')
const SKILL_STYLE =
  'color: var(--mobile-skill-token); background-color: var(--mobile-skill-surface)'

const BaseExtensions = [
  Node.create({ name: 'doc', topNode: true, content: 'paragraph+' }),
  Node.create({
    name: 'paragraph',
    group: 'block',
    content: 'inline*',
    parseHTML: () => [{ tag: 'p' }],
    renderHTML: () => ['p', { style: 'margin:0' }, 0]
  }),
  Node.create({ name: 'text', group: 'inline' }),
  Extension.create({
    name: 'mobileHistory',
    addProseMirrorPlugins: () => [
      history(),
      new Plugin<FieldState>({
        key: fieldKey,
        state: {
          init: () => ({ skill: '', locked: false }),
          apply: (tr, prev) => tr.getMeta(fieldKey) ?? prev
        },
        filterTransaction: (tr, state) =>
          !(tr.docChanged && fieldKey.getState(state)?.locked && !tr.getMeta(DRAFT_SYNC)),
        props: {
          decorations: (state) => {
            const token = fieldKey.getState(state)?.skill ?? ''
            const end = 1 + token.length
            return token && end <= state.doc.content.size && state.doc.textBetween(1, end) === token
              ? DecorationSet.create(state.doc, [Decoration.inline(1, end, { style: SKILL_STYLE })])
              : DecorationSet.empty
          }
        }
      })
    ],
    addKeyboardShortcuts() {
      const run = (cmd: typeof undo) => () => cmd(this.editor.state, this.editor.view.dispatch)
      return {
        'Mod-z': run(undo),
        'Shift-Mod-z': run(redo),
        'Mod-y': run(redo),
        'Shift-Enter': () => this.editor.commands.splitBlock()
      }
    }
  }),
  NativeChatPromptPillKeys
]

export const mobileBotPromptExtensions = (
  pillView: ReturnType<typeof createBotPillViews>['nodeView'],
  onUpdate?: () => void
) => [
  ...BaseExtensions,
  ...(onUpdate
    ? [
        Extension.create({
          name: 'mobilePillFlush',
          addProseMirrorPlugins: () => [
            new Plugin({ key: pillFlushKey, view: () => (onUpdate(), { update: onUpdate }) })
          ]
        })
      ]
    : []),
  Node.create({ ...botMention.botMentionSpec, addNodeView: () => pillView }),
  Node.create({
    name: IMAGE_REFERENCE_NODE,
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes: () => ({ number: { default: 0 } }),
    renderText: ({ node }) => imageMarker(node.attrs.number),
    renderHTML: ({ node }) => [
      'span',
      { 'data-mobile-image-reference': node.attrs.number },
      imageMarker(node.attrs.number)
    ],
    addNodeView: () => pillView
  })
]

export function syncFieldState(view: EditorView, token: string | null, locked: boolean): void {
  const skill = token ?? ''
  const cur = fieldKey.getState(view.state)
  if (cur?.skill !== skill || cur.locked !== locked) {
    view.dispatch(view.state.tr.setMeta(fieldKey, { skill, locked }))
  }
}

export const promptSlice = (schema: Schema, text: string, imageCount = 0): Slice =>
  new Slice(schema.nodeFromJSON(mobilePromptDocument(text, imageCount)).content, 1, 1)

const commonRun = (a: number, b: number, eq: (i: number) => boolean): number => {
  let n = 0
  while (n < Math.min(a, b) && eq(n)) {
    n++
  }
  return n
}

/** Replace only the lines that differ in text or pills, preserving caret; null when already synced. */
export function draftSyncTransaction(
  state: EditorState,
  text: string,
  imageCount = 0
): Transaction | null {
  const { doc, schema, selection } = state
  const { lines, markers, lineStarts, markerEnds } = indexDraftLines(text, imageCount)
  const sameLineAt = (block: ProseMirrorNode, lineIndex: number): boolean =>
    sameLine(
      block,
      lines[lineIndex],
      lineStarts ? lineStarts[lineIndex] : 0,
      markers,
      markerEnds && lineIndex > 0 ? markerEnds[lineIndex - 1] : 0,
      markerEnds ? markerEnds[lineIndex] : 0
    )
  const blocks = doc.childCount
  const head = commonRun(blocks, lines.length, (i) => sameLineAt(doc.child(i), i))
  const tail = commonRun(blocks - head, lines.length - head, (i) =>
    sameLineAt(doc.child(blocks - 1 - i), lines.length - 1 - i)
  )
  if (head + tail === blocks && head + tail === lines.length) {
    return null
  }
  const prev = promptText(doc)
  const diffFrom = commonRun(prev.length, text.length, (i) => prev[i] === text[i])
  const same = commonRun(
    prev.length - diffFrom,
    text.length - diffFrom,
    (i) => prev[prev.length - 1 - i] === text[text.length - 1 - i]
  )
  const [prevTo, nextTo] = [prev.length - same, text.length - same]
  const caret = (pos: number) => {
    const off = promptTextOffset(doc, pos)
    return off < diffFrom ? off : off >= prevTo ? off + nextTo - prevTo : nextTo
  }
  const [anchor, caretHead] = [caret(selection.anchor), caret(selection.head)]
  let [from, to] = [0, 0]
  doc.forEach((c, _o, i) => {
    from += i < head ? c.nodeSize : 0
    to += i < blocks - tail ? c.nodeSize : 0
  })
  const nodes: ProseMirrorNode[] = []
  for (let i = head; i < lines.length - tail; i++) {
    nodes.push(
      schema.nodeFromJSON({
        type: 'paragraph',
        content: lineContent(
          lines[i],
          lineStarts ? lineStarts[i] : 0,
          markers,
          markerEnds && i > 0 ? markerEnds[i - 1] : 0,
          markerEnds ? markerEnds[i] : 0
        )
      })
    )
  }
  const tr = closeHistory(state.tr).replaceWith(from, to, nodes)
  const [a, h] = [anchor, caretHead].map((o) => promptTextPosition(tr.doc, o, 'after'))
  return tr.setSelection(TextSelection.create(tr.doc, a, h)).setMeta(DRAFT_SYNC, true)
}

export const endUndoStep = (view: EditorView): void =>
  view.dispatch(closeHistory(view.state.tr).setMeta(DRAFT_SYNC, true))

export function resetHistory(view: EditorView): void {
  const { doc, selection, plugins } = view.state
  const saved = fieldKey.getState(view.state)
  view.updateState(EditorState.create({ doc, selection, plugins }))
  view.dispatch(view.state.tr.setMeta(fieldKey, saved))
}
