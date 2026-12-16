import { Extension, Node, type NodeViewRendererProps } from '@tiptap/core'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import { Slice, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { botMentionsAt } from '../../../../../../src/shared/bots/bot-mention-context'
import {
  BOT_MENTION_NODE,
  botMentionSpec,
  botMentionText,
  promptDocument
} from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-text'
import { NativeChatPromptPillKeys } from '../../../../../../src/shared/native-chat/input/composer/dom/prompt-pill-keys'

export const DRAFT_SYNC = 'mobileDraftSync'

const leafText = (node: ProseMirrorNode): string =>
  node.type.name === BOT_MENTION_NODE ? botMentionText(node.attrs) : (node.text ?? '')

export const { promptText, promptTextOffset, promptTextPosition } =
  createPromptTextMapping(leafText)

export const promptSliceText = (slice: Slice): string =>
  slice.content.textBetween(0, slice.content.size, '\n', leafText)

type BotPillView = {
  key: number
  dom: HTMLElement
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
}

export function createBotPillViews() {
  let views: readonly BotPillView[] = []
  const listeners = new Set<() => void>()
  let nextKey = 0
  const set = (next: readonly BotPillView[]) => {
    views = next
    listeners.forEach((fn) => fn())
  }
  return {
    read: () => views,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    nodeView: ({ node }: NodeViewRendererProps) => {
      const dom = document.createElement('span')
      dom.contentEditable = 'false'
      dom.dataset.mobileBotMention = String(node.attrs.id)
      const key = nextKey++
      const patch = (change: Partial<BotPillView>) =>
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

const skillKey = new PluginKey<string>('mobileLeadingSkill')
const lockKey = new PluginKey<boolean>('mobileFieldLock')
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
      new Plugin<string>({
        key: skillKey,
        state: { init: () => '', apply: (tr, token) => tr.getMeta(skillKey) ?? token },
        props: {
          decorations: (state) => {
            const token = skillKey.getState(state) ?? ''
            const end = 1 + token.length
            return token && end <= state.doc.content.size && state.doc.textBetween(1, end) === token
              ? DecorationSet.create(state.doc, [Decoration.inline(1, end, { style: SKILL_STYLE })])
              : DecorationSet.empty
          }
        }
      }),
      new Plugin<boolean>({
        key: lockKey,
        state: { init: () => false, apply: (tr, locked) => tr.getMeta(lockKey) ?? locked },
        filterTransaction: (tr, state) =>
          !(tr.docChanged && lockKey.getState(state) && !tr.getMeta(DRAFT_SYNC))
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
) => [...BaseExtensions, Node.create({ ...botMentionSpec, addNodeView: () => pillView })]

export function syncFieldState(view: EditorView, token: string | null, locked: boolean): void {
  const next = token ?? ''
  if ((skillKey.getState(view.state) ?? '') !== next || lockKey.getState(view.state) !== locked) {
    view.dispatch(view.state.tr.setMeta(skillKey, next).setMeta(lockKey, locked))
  }
}

export const promptSlice = (schema: Schema, text: string): Slice =>
  new Slice(schema.nodeFromJSON(promptDocument(text)).content, 1, 1)

const sameLine = (block: ProseMirrorNode, line: string): boolean => {
  let pills = 0
  block.forEach((child) => void (child.isText || pills++))
  return (
    block.textBetween(0, block.content.size, '\n', leafText) === line &&
    pills === botMentionsAt(line).length
  )
}

/** Replace only the lines that differ in text or pills, preserving caret; null when already synced. */
export function draftSyncTransaction(state: EditorState, text: string): Transaction | null {
  const { doc, schema, selection } = state
  const lines = text.split('\n')
  const blocks = doc.childCount
  let [head, tail] = [0, 0]
  while (head < Math.min(blocks, lines.length) && sameLine(doc.child(head), lines[head])) {
    head++
  }
  while (
    tail < Math.min(blocks, lines.length) - head &&
    sameLine(doc.child(blocks - 1 - tail), lines[lines.length - 1 - tail])
  ) {
    tail++
  }
  if (head + tail === blocks && head + tail === lines.length) {
    return null
  }
  const prev = promptText(doc)
  const shortest = Math.min(prev.length, text.length)
  let [diffFrom, same] = [0, 0]
  while (diffFrom < shortest && prev[diffFrom] === text[diffFrom]) {
    diffFrom++
  }
  while (
    same < shortest - diffFrom &&
    prev[prev.length - 1 - same] === text[text.length - 1 - same]
  ) {
    same++
  }
  const [prevTo, nextTo] = [prev.length - same, text.length - same]
  const caret = (pos: number) => {
    const off = promptTextOffset(doc, pos)
    return off < diffFrom ? off : off >= prevTo ? off + nextTo - prevTo : nextTo
  }
  const [anchor, caretHead] = [caret(selection.anchor), caret(selection.head)]
  let [from, to] = [0, 0]
  doc.forEach((child, _o, i) => {
    from += i < head ? child.nodeSize : 0
    to += i < blocks - tail ? child.nodeSize : 0
  })
  const nodes = lines
    .slice(head, lines.length - tail)
    .map((line) => schema.nodeFromJSON(promptDocument(line)).child(0))
  const tr = closeHistory(state.tr).replaceWith(from, to, nodes)
  const [nextAnchor, nextHead] = [
    promptTextPosition(tr.doc, anchor, 'after'),
    promptTextPosition(tr.doc, caretHead, 'after')
  ]
  return tr
    .setSelection(TextSelection.create(tr.doc, nextAnchor, nextHead))
    .setMeta(DRAFT_SYNC, true)
}

export const endUndoStep = (view: EditorView): void =>
  view.dispatch(closeHistory(view.state.tr).setMeta(DRAFT_SYNC, true))

export function resetHistory(view: EditorView): void {
  const { doc, selection, plugins } = view.state
  const [locked, skill] = [
    lockKey.getState(view.state) ?? false,
    skillKey.getState(view.state) ?? ''
  ]
  view.updateState(EditorState.create({ doc, selection, plugins }))
  view.dispatch(view.state.tr.setMeta(lockKey, locked).setMeta(skillKey, skill))
}
