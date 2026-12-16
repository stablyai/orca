import { Extension, Node, type NodeViewRendererProps } from '@tiptap/core'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import { Slice, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { botMentionsAt } from '../../../../../../src/shared/bots/bot-mention-context'
import * as botMention from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-text'
import { NativeChatPromptPillKeys } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'

export const DRAFT_SYNC = 'mobileDraftSync'

const leafText = (node: ProseMirrorNode): string =>
  node.type.name === botMention.BOT_MENTION_NODE
    ? botMention.botMentionText(node.attrs)
    : (node.text ?? '')

export const { promptText, promptTextOffset, promptTextPosition } =
  createPromptTextMapping(leafText)

export const promptSliceText = (slice: Slice): string =>
  slice.content.textBetween(0, slice.content.size, '\n', leafText)

type Pill = {
  key: number
  dom: HTMLElement
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
}

export function createBotPillViews() {
  let views: readonly Pill[] = []
  const listeners = new Set<() => void>()
  let nextKey = 0
  const set = (next: readonly Pill[]) => {
    views = next
    listeners.forEach((fn) => fn())
  }
  return {
    read: () => views,
    subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    nodeView: ({ node }: NodeViewRendererProps) => {
      const dom = Object.assign(document.createElement('span'), { contentEditable: 'false' })
      dom.dataset.mobileBotMention = String(node.attrs.id)
      const key = nextKey++
      const patch = (change: Partial<Pill>) =>
        set(views.map((view) => (view.key === key ? { ...view, ...change } : view)))
      set([...views, { key, dom, attrs: node.attrs, selected: false }])
      return {
        dom,
        update: (next: ProseMirrorNode) =>
          next.type === node.type ? (patch({ attrs: next.attrs }), true) : false,
        selectNode: () => patch({ selected: true }),
        deselectNode: () => patch({ selected: false }),
        ignoreMutation: () => true,
        destroy: () => set(views.filter((view) => view.key !== key))
      }
    }
  }
}

type FieldState = { skill: string; locked: boolean }
const fieldKey = new PluginKey<FieldState>('mobileFieldState')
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
  pillView: ReturnType<typeof createBotPillViews>['nodeView']
) => [...BaseExtensions, Node.create({ ...botMention.botMentionSpec, addNodeView: () => pillView })]

export function syncFieldState(view: EditorView, token: string | null, locked: boolean): void {
  const skill = token ?? ''
  const cur = fieldKey.getState(view.state)
  if (cur?.skill !== skill || cur.locked !== locked) {
    view.dispatch(view.state.tr.setMeta(fieldKey, { skill, locked }))
  }
}

export const promptSlice = (schema: Schema, text: string): Slice =>
  new Slice(schema.nodeFromJSON(botMention.promptDocument(text)).content, 1, 1)

const sameLine = (block: ProseMirrorNode, line: string): boolean => {
  let pills = 0
  block.forEach((child) => void (child.isText || pills++))
  return (
    block.textBetween(0, block.content.size, '\n', leafText) === line &&
    pills === botMentionsAt(line).length
  )
}

const commonRun = (a: number, b: number, eq: (i: number) => boolean): number => {
  let n = 0
  while (n < Math.min(a, b) && eq(n)) {
    n++
  }
  return n
}

/** Replace only the lines that differ in text or pills, preserving caret; null when already synced. */
export function draftSyncTransaction(state: EditorState, text: string): Transaction | null {
  const { doc, schema, selection } = state
  const lines = text.split('\n')
  const blocks = doc.childCount
  const head = commonRun(blocks, lines.length, (i) => sameLine(doc.child(i), lines[i]))
  const tail = commonRun(blocks - head, lines.length - head, (i) =>
    sameLine(doc.child(blocks - 1 - i), lines[lines.length - 1 - i])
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
  const nodes = lines
    .slice(head, lines.length - tail)
    .map((line) => schema.nodeFromJSON(botMention.promptDocument(line)).child(0))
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
