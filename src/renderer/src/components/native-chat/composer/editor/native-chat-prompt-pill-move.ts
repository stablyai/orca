import type { Node } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '#shared/native-chat/input/composer/agent-image-paste'
import {
  FILE_REFERENCE_NODE,
  IMAGE_REFERENCE_NODE
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { SIDE_CHAT_NODE } from './native-chat-side-chat-node'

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
    (!left || left.type.name === SIDE_CHAT_NODE || left.text?.endsWith(' ') || trailingSpace)
  const spaceBefore =
    (!right || trailingSpace || CLOSE_PUNCTUATION.test(right.text ?? '')) &&
    /\S $/u.test(left?.text ?? '')
  tr.delete(spaceBefore ? from - 1 : from, spaceAfter ? end + 1 : end)
}

/** Keep the original atom (including paths and pending paste identity) throughout one undo step. */
export function movePromptPill(
  state: EditorState,
  { node, from }: PromptPill,
  target: number
): Transaction | null {
  const { doc, tr, schema } = state
  if (from !== null) {
    deletePromptPill(tr, from)
  }

  const at = tr.mapping.map(target)
  const { nodeBefore, nodeAfter } = tr.doc.resolve(at)
  // An unquoted @path would swallow punctuation as part of the filename.
  const needsSeparator =
    node.type.name === FILE_REFERENCE_NODE &&
    !NATIVE_CHAT_QUOTED_FILE_REFERENCE.test(node.attrs.token)
  const lead =
    nodeBefore &&
    nodeBefore.type.name !== SIDE_CHAT_NODE &&
    !/\s$/u.test(nodeBefore.text ?? '') &&
    (needsSeparator || !OPEN_PUNCTUATION.test(nodeBefore.text ?? ''))
  const trail =
    !/^\s/u.test(nodeAfter?.text ?? '') &&
    (needsSeparator || !CLOSE_PUNCTUATION.test(nodeAfter?.text ?? ''))
  const content = [node]
  if (lead) {
    content.unshift(schema.text(' '))
  }
  if (trail) {
    content.push(schema.text(' '))
  }
  tr.insert(at, content)
  if (tr.doc.eq(doc)) {
    return null
  }
  const caret = at + content.length + (nodeAfter?.text?.startsWith(' ') ? 1 : 0)
  return tr
    .setSelection(TextSelection.create(tr.doc, caret))
    .setMeta('uiEvent', 'drop')
    .scrollIntoView()
}
