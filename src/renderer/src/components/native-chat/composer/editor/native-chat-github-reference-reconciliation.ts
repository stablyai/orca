import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import {
  GITHUB_REFERENCE_NODE,
  githubReferencesByOffset
} from '../../../../../../shared/native-chat/input/composer/native-chat-github-reference'
import { promptLeafText, promptText } from './native-chat-prompt-document'
import { githubPromptNodeParts } from './native-chat-github-reference-parts'

const ordinaryText = /^[\p{L}\p{N} ]*$/u

function blockSource(block: Node, to = block.content.size): string {
  return block.textBetween(0, to, '', (node) =>
    node.type.name === GITHUB_REFERENCE_NODE ? '\uFFFC' : promptLeafText(node)
  )
}

function editsOnlyProse(tr: Transaction): boolean {
  if (!tr.docChanged) {
    return true
  }
  const step = tr.steps[0]
  if (
    !(step instanceof ReplaceStep) ||
    tr.steps.length !== 1 ||
    step.slice.openStart ||
    step.slice.openEnd
  ) {
    return false
  }
  const inserted = step.slice.content
  const insertedText = inserted.firstChild?.text
  if (
    inserted.size &&
    (inserted.childCount !== 1 || !insertedText || !ordinaryText.test(insertedText))
  ) {
    return false
  }
  const doc = tr.before
  const from = doc.resolve(step.from)
  const to = doc.resolve(step.to)
  if (!from.sameParent(to) || from.parent.type.name !== 'paragraph') {
    return false
  }
  const block = from.parent
  const removed = block.textBetween(from.parentOffset, to.parentOffset, '', '\uFFFC')
  if (!ordinaryText.test(removed) || !/\S/u.test(blockSource(block, from.parentOffset))) {
    return false
  }
  const index = from.index(0)
  const preceding = doc.maybeChild(index - 1)
  const line = blockSource(block)
  if (step.from === step.to && step.from === doc.content.size - 1) {
    // A trailing word can still introduce or invalidate a link definition on this or the preceding line.
    return (
      /[\p{L}\uFFFC]/u.test(line) &&
      !/[:<>]/u.test(line) &&
      !(preceding && blockSource(preceding).includes(':'))
    )
  }
  // Blank lines isolate inline Markdown. Keeping the line's first word preserves its indentation and block.
  const following = doc.maybeChild(index + 1)
  return (
    !preceding?.content.size && !following?.content.size && /^[\p{L}\p{N} \uFFFC]+$/u.test(line)
  )
}

function reconcileGitHubReferences(state: EditorState): Transaction | null {
  const { doc, schema, tr } = state
  let references: ReturnType<typeof githubReferencesByOffset> | undefined
  let offset = 0
  doc.forEach((block, blockPos, index) => {
    if (index > 0) {
      offset++
    }
    block.forEach((node, inlinePos) => {
      const value = promptLeafText(node)
      const start = offset
      offset += value.length
      if (
        block.type.name !== 'paragraph' ||
        (node.type.name !== GITHUB_REFERENCE_NODE && !(node.isText && value.includes('[')))
      ) {
        return
      }
      references ??= githubReferencesByOffset(promptText(doc))
      const parts = githubPromptNodeParts(node.type.name, node.attrs, value, references, start)
      if (!parts) {
        return
      }
      let pos = tr.mapping.map(blockPos + 1 + inlinePos)
      for (const part of parts) {
        if (typeof part === 'string') {
          if (!node.isText) {
            tr.replaceWith(pos, pos + node.nodeSize, part ? schema.text(part, node.marks) : [])
          }
          pos += part.length
        } else {
          const chip = schema.nodes[GITHUB_REFERENCE_NODE].create(part, null, node.marks)
          tr.replaceWith(pos, pos + (node.isText ? part.token.length : node.nodeSize), chip)
          pos += chip.nodeSize
        }
      }
    })
  })
  return tr.docChanged ? tr : null
}

export const NativeChatGitHubReferenceReconciliation = Extension.create({
  name: 'nativeChatGitHubReferenceReconciliation',
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction: (transactions, _old, state) =>
        transactions.every(editsOnlyProse) ? null : reconcileGitHubReferences(state)
    })
  ]
})
