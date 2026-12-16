// The page field's editor: plain lines with each picked bot's token as one inline pill. The
// parent's raw draft stays the text; this maps it to the document and back.
import { Extension, Node, type NodeViewRendererProps } from '@tiptap/core'
import { closeHistory, history, redo, undo } from '@tiptap/pm/history'
import { Fragment, Slice, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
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

/** Marks a transaction the parent's draft asked for, which it so needn't hear back. */
export const DRAFT_SYNC = 'mobileDraftSync'

const leafText = (node: ProseMirrorNode): string =>
  node.type.name === BOT_MENTION_NODE ? botMentionText(node.attrs) : (node.text ?? '')

export const { promptText, promptTextOffset, promptTextPosition } =
  createPromptTextMapping(leafText)

/** Copied or cut content as draft text: each pill as its whole token, so a paste keeps the bot. */
export const promptSliceText = (slice: Slice): string =>
  slice.content.textBetween(0, slice.content.size, '\n', leafText)

/** A pill's mounted box, its token attrs and whether it is selected, for the field to portal into. */
export type MobileBotPillView = {
  key: number
  dom: HTMLElement
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
}

/** The pills the editor has mounted; the field renders each into its box. */
export function createBotPillViews() {
  let views: readonly MobileBotPillView[] = []
  const listeners = new Set<() => void>()
  let nextKey = 0
  const set = (next: readonly MobileBotPillView[]) => {
    views = next
    for (const listener of listeners) {
      listener()
    }
  }
  const nodeView = ({ node }: NodeViewRendererProps) => {
    const dom = document.createElement('span')
    dom.contentEditable = 'false'
    dom.dataset.mobileBotMention = String(node.attrs.id)
    const key = nextKey++
    const patch = (change: Partial<MobileBotPillView>) =>
      set(views.map((view) => (view.key === key ? { ...view, ...change } : view)))
    set([...views, { key, dom, attrs: node.attrs, selected: false }])
    return {
      dom,
      update: (next: ProseMirrorNode) => {
        if (next.type !== node.type) {
          return false
        }
        patch({ attrs: next.attrs })
        return true
      },
      selectNode: () => patch({ selected: true }),
      deselectNode: () => patch({ selected: false }),
      ignoreMutation: () => true,
      destroy: () => set(views.filter((view) => view.key !== key))
    }
  }
  return {
    nodeView,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    read: () => views
  }
}

const Doc = Node.create({ name: 'doc', topNode: true, content: 'paragraph+' })
const Paragraph = Node.create({
  name: 'paragraph',
  group: 'block',
  content: 'inline*',
  parseHTML: () => [{ tag: 'p' }],
  renderHTML: () => ['p', { style: 'margin:0' }, 0]
})
const Text = Node.create({ name: 'text', group: 'inline' })

const History = Extension.create({
  name: 'mobileHistory',
  addProseMirrorPlugins: () => [history()],
  addKeyboardShortcuts() {
    const run = (command: typeof undo) => () =>
      command(this.editor.state, this.editor.view.dispatch)
    return { 'Mod-z': run(undo), 'Shift-Mod-z': run(redo), 'Mod-y': run(redo) }
  }
})

const skillKey = new PluginKey<string>('mobileLeadingSkill')
const lockKey = new PluginKey<boolean>('mobileFieldLock')

// The field sets these from the theme, so a theme change needs no new editor.
const SKILL_STYLE =
  'color: var(--mobile-skill-token); background-color: var(--mobile-skill-surface)'

/** The leading skill drawn highlighted in place, and a locked field that keeps focus but takes no edit. */
function fieldPlugins(): Plugin[] {
  return [
    new Plugin<string>({
      key: skillKey,
      state: {
        init: () => '',
        apply: (tr, token) => tr.getMeta(skillKey) ?? token
      },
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
  ]
}

export function mobileBotPromptExtensions(
  pillView: ReturnType<typeof createBotPillViews>['nodeView']
) {
  return [
    Doc,
    Paragraph,
    Text,
    History,
    Node.create({ ...botMentionSpec, addNodeView: () => pillView }),
    NativeChatPromptPillKeys,
    Extension.create({
      name: 'mobileFieldState',
      addProseMirrorPlugins: fieldPlugins
    })
  ]
}

export function setLeadingSkill(view: EditorView, token: string | null): void {
  if ((skillKey.getState(view.state) ?? '') !== (token ?? '')) {
    view.dispatch(view.state.tr.setMeta(skillKey, token ?? ''))
  }
}

export function setFieldLocked(view: EditorView, locked: boolean): void {
  if (lockKey.getState(view.state) !== locked) {
    view.dispatch(view.state.tr.setMeta(lockKey, locked))
  }
}

function lineNodes(schema: Schema, lines: readonly string[]): ProseMirrorNode[] {
  return lines.map((line) => schema.nodeFromJSON(promptDocument(line)).child(0))
}

/** Plain text as prompt content, with any bot token in it as its pill. */
export function promptSlice(schema: Schema, text: string): Slice {
  return new Slice(schema.nodeFromJSON(promptDocument(text)).content, 1, 1)
}

const sameLine = (block: ProseMirrorNode, line: string): boolean => {
  let pills = 0
  block.forEach((child) => void (child.isText || pills++))
  return (
    block.textBetween(0, block.content.size, '\n', leafText) === line &&
    pills === botMentionsAt(line).length
  )
}

/** Where `next` differs from `prev`: the shared head, then each side's end of the change. */
function changedText(prev: string, next: string) {
  const shortest = Math.min(prev.length, next.length)
  let from = 0
  while (from < shortest && prev[from] === next[from]) {
    from++
  }
  let same = 0
  while (same < shortest - from && prev[prev.length - 1 - same] === next[next.length - 1 - same]) {
    same++
  }
  return { from, prevTo: prev.length - same, nextTo: next.length - same }
}

/** A transaction that makes the document read `text`, replacing only the lines that differ in text
 *  or in which tokens are pills, with the caret kept where it was in the text; null when it already
 *  does. Its own undo step. */
export function draftSyncTransaction(state: EditorState, text: string): Transaction | null {
  const { doc, schema, selection } = state
  const lines = text.split('\n')
  const blocks = doc.childCount
  let head = 0
  while (head < Math.min(blocks, lines.length) && sameLine(doc.child(head), lines[head])) {
    head++
  }
  let tail = 0
  while (
    tail < Math.min(blocks, lines.length) - head &&
    sameLine(doc.child(blocks - 1 - tail), lines[lines.length - 1 - tail])
  ) {
    tail++
  }
  if (head + tail === blocks && head + tail === lines.length) {
    return null
  }
  const prevText = promptText(doc)
  const change = changedText(prevText, text)
  const caret = (position: number) => {
    const offset = promptTextOffset(doc, position)
    return offset < change.from
      ? offset
      : offset >= change.prevTo
        ? offset + change.nextTo - change.prevTo
        : change.nextTo
  }
  const [anchor, caretHead] = [caret(selection.anchor), caret(selection.head)]
  let from = 0
  for (let index = 0; index < head; index++) {
    from += doc.child(index).nodeSize
  }
  let to = from
  for (let index = head; index < blocks - tail; index++) {
    to += doc.child(index).nodeSize
  }
  const tr = closeHistory(state.tr)
  tr.replaceWith(from, to, Fragment.from(lineNodes(schema, lines.slice(head, lines.length - tail))))
  tr.setSelection(
    TextSelection.create(
      tr.doc,
      promptTextPosition(tr.doc, anchor, 'after'),
      promptTextPosition(tr.doc, caretHead, 'after')
    )
  )
  return tr.setMeta(DRAFT_SYNC, true)
}

/** Ends the undo step, so the next edit can't merge into the one before. */
export function endUndoStep(view: EditorView): void {
  view.dispatch(closeHistory(view.state.tr).setMeta(DRAFT_SYNC, true))
}

/** Forgets undo history, as a sent or switched draft starts anew; keeps the field's lock and skill. */
export function resetHistory(view: EditorView): void {
  const { doc, selection, plugins } = view.state
  const locked = lockKey.getState(view.state) ?? false
  const skill = skillKey.getState(view.state) ?? ''
  view.updateState(EditorState.create({ doc, selection, plugins }))
  view.dispatch(view.state.tr.setMeta(lockKey, locked).setMeta(skillKey, skill))
}
