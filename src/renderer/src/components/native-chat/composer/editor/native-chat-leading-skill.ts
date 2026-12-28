import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { SKILL_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { isNativeChatLeadingSkillPosition } from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import { promptLeafText } from './native-chat-prompt-document'

function nonLeadingSkillsToText(
  state: EditorState,
  interactionModeAgent: string | undefined
): Transaction | null {
  let tr: Transaction | null = null
  let first = true
  state.doc.descendants((node, pos) => {
    const token = node.attrs.token
    if (node.type.name !== SKILL_NODE || typeof token !== 'string' || !token.startsWith('/')) {
      return
    }
    // Only the first skill can lead, so the text before the rest is never read.
    const before = first ? state.doc.textBetween(0, pos, '\n', promptLeafText) : null
    const leads =
      before !== null &&
      isNativeChatLeadingSkillPosition(before, before.length, interactionModeAgent)
    first = false
    if (!leads) {
      tr ??= state.tr
      const from = tr.mapping.map(pos)
      tr.insertText(token, from, from + node.nodeSize)
    }
  })
  return tr
}

export function restrictSkillPillsToStart(
  editor: Editor,
  interactionModeAgent: string | undefined
): () => void {
  const key = new PluginKey('leadingSkill')
  editor.registerPlugin(
    new Plugin({
      key,
      appendTransaction: (changes, _old, state) =>
        changes.some((change) => change.docChanged)
          ? nonLeadingSkillsToText(state, interactionModeAgent)
          : null
    })
  )
  const restored = nonLeadingSkillsToText(editor.state, interactionModeAgent)
  if (restored) {
    editor.view.dispatch(restored.setMeta('addToHistory', false).setMeta('preventUpdate', true))
  }
  return () => {
    editor.unregisterPlugin(key)
  }
}
