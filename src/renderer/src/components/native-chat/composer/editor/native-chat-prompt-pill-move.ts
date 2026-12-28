import type { Node } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '#shared/native-chat/input/composer/agent-image-paste'
import {
  FILE_REFERENCE_NODE,
  IMAGE_REFERENCE_NODE
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { SIDE_CHAT_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'

export type PromptPill = { node: Node; from: number | null }

const OPEN_PUNCTUATION = /[\p{Ps}\p{Pi}]$/u
const CLOSE_PUNCTUATION = /^[\p{Pe}\p{Pf}.,!?;:，。！？、…]/u

/** A thumbnail can put its reference back after the user deleted just the inline pill. */
export function imagePill(
  state: EditorState,
  attachmentId: string,
  pending: boolean
): PromptPill | null {
  let found: PromptPill | undefined
  const type = state.schema.nodes[IMAGE_REFERENCE_NODE]
  state.doc.descendants((node, pos) => {
    if (!found && node.type === type && node.attrs.attachmentId === attachmentId) {
      found = { from: pos, node }
    }
    return !found
  })
  // In a text-only chat the temporary thumbnail will become a file reference.
  return found ?? (pending ? null : { from: null, node: type.create({ attachmentId }) })
}

/** Remove just the separator(s) belonging to the pill, keeping indentation and word breaks. */
export function deletePromptPill(tr: Transaction, from: number): void {
  const end = from + 1
  const left = tr.doc.resolve(from).nodeBefore
  const { nodeAfter: right, parent, parentOffset } = tr.doc.resolve(end)
  const trailingSpace = right?.text === ' ' && parentOffset + 1 === parent.content.size
  const spaceAfter =
    right?.text?.startsWith(' ') &&
    (!left ||
      left.type.name === SIDE_CHAT_NODE ||
      left.type.name === 'hardBreak' ||
      left.text?.endsWith(' ') ||
      trailingSpace)
  const spaceBefore =
    (!right ||
      right.type.name === 'hardBreak' ||
      trailingSpace ||
      CLOSE_PUNCTUATION.test(right.text ?? '')) &&
    /\S $/u.test(left?.text ?? '')
  tr.delete(spaceBefore ? from - 1 : from, spaceAfter ? end + 1 : end)
}

// An unquoted @path would swallow punctuation as part of the filename.
function unquotedFile(node: Node): boolean {
  return (
    node.type.name === FILE_REFERENCE_NODE &&
    !NATIVE_CHAT_QUOTED_FILE_REFERENCE.test(node.attrs.token)
  )
}

/** A delayed drop follows the edit, but leaves a caret the user has moved alone. */
export function insertPromptPills(
  tr: Transaction,
  at: number,
  pills: Node[],
  moveCaret = tr.selection.empty && tr.selection.from === at
): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(at)
  const space = tr.doc.type.schema.text(' ')
  const lead =
    nodeBefore &&
    nodeBefore.type.name !== SIDE_CHAT_NODE &&
    nodeBefore.type.name !== 'hardBreak' &&
    !/\s$/u.test(nodeBefore.text ?? '') &&
    (unquotedFile(pills[0]) || !OPEN_PUNCTUATION.test(nodeBefore.text ?? ''))
  const trail =
    nodeAfter?.type.name !== 'hardBreak' &&
    !/^\s/u.test(nodeAfter?.text ?? '') &&
    (unquotedFile(pills.at(-1)!) || !CLOSE_PUNCTUATION.test(nodeAfter?.text ?? ''))
  const content = pills.flatMap((pill, i) => (i ? [space, pill] : [pill]))
  if (lead) {
    content.unshift(space)
  }
  if (trail) {
    content.push(space)
  }
  tr.insert(at, content)
  if (moveCaret) {
    const caret = at + content.length + (nodeAfter?.text?.startsWith(' ') ? 1 : 0)
    tr.setSelection(TextSelection.create(tr.doc, caret))
  }
}

/** Keep the original atom (including paths and pending paste identity) throughout one undo step. */
export function movePromptPill(
  state: EditorState,
  { node, from }: PromptPill,
  target: number
): Transaction | null {
  const { doc, tr } = state
  if (from !== null) {
    deletePromptPill(tr, from)
  }

  insertPromptPills(tr, tr.mapping.map(target), [node], true)
  if (tr.doc.eq(doc)) {
    return null
  }
  return tr.setMeta('uiEvent', 'drop').scrollIntoView()
}
