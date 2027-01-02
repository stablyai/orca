import { spacedMention } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { botMentionSpec } from '#shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '#shared/native-chat/input/composer/dom/prompt-text'
import type { OrchestrationAgentReference } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { NativeChatFileReferencePill } from './NativeChatFileReferencePill'
import { NativeChatPastedTextCardPill } from './NativeChatPastedTextCard'
import { NativeChatSkillPill, skillLabel } from './NativeChatSkillPill'
import { NativeChatImageReferencePill } from './NativeChatImageReferencePill'
import { attachmentGaps } from './native-chat-attachment-removal'
import { NativeChatBotMentionPill } from './NativeChatBotMentionPill'
import { NativeChatPromptPillKeys } from './native-chat-prompt-pill-keys'
import {
  formatNativeChatFileReference,
  quoteNativeChatFileReference
} from '#shared/native-chat/input/composer/agent-image-paste'
import { imageReferenceToken } from '#shared/native-chat/attachments/native-chat-image-reference'
import {
  COLLAPSED_PASTE_NODE,
  FILE_REFERENCE_NODE,
  IMAGE_REFERENCE_NODE,
  SKILL_NODE,
  promptLeafString,
  promptTextContent
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { ReactNodeViewRenderer, Node, type Editor, type JSONContent } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { MarkdownTextEdit } from '#shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { AgentJournalSkillRef } from '#shared/agent-session/journal/agent-session-journal-types'
import { parseAgentSessionInteractionCommand } from '#shared/agent-session/options/permissions/agent-session-interaction-mode'

export const NativeChatSkill = Node.create({
  name: SKILL_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatSkillPill),
  // `path`: the file the agent selects the skill by, when it reported one; the text stays the token.
  addAttributes: () => ({ token: { default: '' }, path: { default: '' } }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => [
    'span',
    {
      'data-native-chat-skill': node.attrs.token,
      contenteditable: 'false',
      class:
        'inline-flex items-center gap-1 rounded-full border border-border bg-muted px-1.5 text-xs font-medium text-muted-foreground align-baseline select-none'
    },
    ['span', { 'aria-hidden': 'true' }, 'ϟ'],
    ['span', {}, skillLabel(String(node.attrs.token))]
  ]
})

/** A file attached by path. `token` is the reference the agent reads; the pill shows the filename. */
export const NativeChatFileReference = Node.create({
  name: FILE_REFERENCE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatFileReferencePill),
  addAttributes: () => ({ token: { default: '' }, path: { default: '' } }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => ['span', { 'data-native-chat-file-reference': node.attrs.path }]
})

export const NativeChatImageReference = Node.create({
  name: IMAGE_REFERENCE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatImageReferencePill),
  addProseMirrorPlugins: () => [attachmentGaps],
  addAttributes: () => ({ attachmentId: { default: '' } }),
  renderText: ({ node }) => imageReferenceToken(node.attrs.attachmentId),
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-image-reference': node.attrs.attachmentId }
  ]
})

export const NativeChatBotMention = Node.create({
  ...botMentionSpec,
  addAttributes: () => ({
    ...botMentionSpec.addAttributes(),
    pickedOnHost: { default: null, rendered: false }
  }),
  addNodeView: () => ReactNodeViewRenderer(NativeChatBotMentionPill)
})

function collapsedPasteHtmlChildren(text: string): (string | ['br'])[] {
  const lines = text.split('\n')
  const children: (string | ['br'])[] = []
  lines.forEach((line, index) => {
    if (index > 0) {
      children.push(['br'])
    }
    if (line !== '') {
      children.push(line)
    }
  })
  return children
}

/** A medium-length paste collapsed visually into an editable card while serializing as plain text. */
export const NativeChatCollapsedPaste = Node.create({
  name: COLLAPSED_PASTE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatPastedTextCardPill),
  addAttributes: () => ({ text: { default: '' } }),
  renderText: ({ node }) => String(node.attrs.text ?? ''),
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-collapsed-paste': '', style: 'white-space: pre-wrap' },
    ...collapsedPasteHtmlChildren(String(node.attrs.text ?? ''))
  ]
})

/** The composer's pill nodes, with the keys that delete and step over them in one press. */
export const nativeChatPromptPills = [
  NativeChatSkill,
  NativeChatFileReference,
  NativeChatImageReference,
  NativeChatBotMention,
  NativeChatCollapsedPaste,
  NativeChatPromptPillKeys
]

// Keep the launch host with picked and pasted pills through undo and draft restore, off the wire.
export function promptMentionContent(text: string, pickedOnHost?: string | null): JSONContent {
  const doc = promptTextContent(text)
  if (pickedOnHost && text.includes('[Bot: ')) {
    for (const block of doc.content ?? []) {
      for (const part of block.content ?? []) {
        if (part.type === botMentionSpec.name) {
          part.attrs = { ...part.attrs, pickedOnHost }
        }
      }
    }
  }
  return doc
}

/** Replaces text offsets `from`..`to` with `lead`, a picked mention's token and whitespace. A bot's
 *  token becomes its pill. Its own undo step, as a picked skill is: undo gives back the typed `@query`. */
export function insertPromptMention(
  editor: Editor,
  from: number,
  to: number,
  token: string,
  agent?: OrchestrationAgentReference,
  lead = '',
  pickedOnHost?: string | null
): void {
  // Mid-IME the composition owns the field: editing under it garbles the composed text. The
  // composer drops a pick made then, as it always has (its own write also defers to the IME).
  if (editor.view.composing) {
    return
  }
  const { doc } = editor.state
  const range = { from: promptTextPosition(doc, from), to: promptTextPosition(doc, to) }
  const [line] = promptMentionContent(lead + spacedMention(token), pickedOnHost).content ?? []
  const content = agent
    ? [
        ...(lead ? [{ type: 'text', text: lead }] : []),
        {
          type: 'nativeChatAgentReference',
          attrs: {
            label: agent.label,
            address: agent.address,
            hostKey: agent.hostKey,
            agentType: agent.agentType ?? ''
          }
        },
        { type: 'text', text: ' ' }
      ]
    : (line?.content ?? [])
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.chain().insertContentAt(range, content).run()
  editor.view.dispatch(closeHistory(editor.state.tr))
}

export function promptSkillRefs(document: JSONContent | undefined): AgentJournalSkillRef[] {
  if (!document) {
    return []
  }
  const token = document.attrs?.token
  const path = document.attrs?.path
  const own =
    document.type === NativeChatSkill.name &&
    typeof token === 'string' &&
    typeof path === 'string' &&
    token.length > 1 &&
    path.length > 0
      ? [{ name: token.slice(1), path }]
      : []
  return [...own, ...(document.content ?? []).flatMap((child) => promptSkillRefs(child))]
}

/** Files or images attached inline as pills. */
export function promptHasAttachmentReferences(document: JSONContent | undefined): boolean {
  return (
    document !== undefined &&
    (document.type === NativeChatFileReference.name ||
      document.type === NativeChatImageReference.name ||
      (document.content ?? []).some(promptHasAttachmentReferences))
  )
}

export function promptHasInteractionModeSkill(
  agent: string,
  text: string,
  document: JSONContent | undefined
): boolean {
  const parsed = parseAgentSessionInteractionCommand(agent, text)
  if (parsed === null || !document) {
    return false
  }
  const firstInline = document.type === 'doc' ? document.content?.[0]?.content?.[0] : undefined
  const token = firstInline?.attrs?.token
  const path = firstInline?.attrs?.path
  return (
    firstInline?.type === NativeChatSkill.name &&
    typeof token === 'string' &&
    typeof path === 'string' &&
    path.length > 0 &&
    token.toLowerCase() === parsed.token
  )
}

export function fileReferenceContent(path: string, staged = false): JSONContent {
  return {
    type: NativeChatFileReference.name,
    attrs: {
      token: staged ? quoteNativeChatFileReference(path) : formatNativeChatFileReference(path),
      path
    }
  }
}

/** A pill reads as its token and a hard break as a newline, so the text is what the agent receives. */
export function promptLeafText(node: ProseMirrorNode): string {
  return promptLeafString(node.type.name, node.attrs, node.text)
}

export const { promptText, promptTextOffset, promptTextPosition, promptTextPositions } =
  createPromptTextMapping(promptLeafText)

/** Puts prompt content in place of the selection as a paste, which undoes on its own. */
export function pastePromptContent(view: EditorView, content: ProseMirrorNode): void {
  const tr = view.state.tr.replaceSelection(new Slice(content.content, 1, 1))
  view.dispatch(tr.scrollIntoView().setMeta('uiEvent', 'paste'))
}

/** Replaces prompt-text ranges and sets the selection as one undo step. False, changing nothing,
 *  when a range edge falls inside a pill's text. */
export function applyPromptTextChanges(
  editor: Editor,
  { changes, selection }: MarkdownTextEdit
): boolean {
  const { doc } = editor.state
  const edges = changes.flatMap((change) => [change.from, change.to])
  const before = promptTextPositions(doc, edges, 'before')
  const after = promptTextPositions(doc, edges, 'after')
  // An offset inside a pill's token resolves to different sides of it.
  if (before.some((position, index) => position !== after[index])) {
    return false
  }
  const tr = closeHistory(editor.state.tr)
  // Last first, so the earlier positions still hold; small steps keep tracked positions mapped.
  for (let index = changes.length - 1; index >= 0; index--) {
    const { text } = changes[index]
    const [from, to] = [before[index * 2], before[index * 2 + 1]]
    // Markers, numbers and indents within a line need no slice fitting, which dominates long lists.
    if (!text.includes('\n')) {
      tr.insertText(text, from, to)
    } else {
      const content = editor.schema.nodeFromJSON(promptTextContent(text))
      tr.replaceRange(from, to, new Slice(content.content, 1, 1))
    }
  }
  const [start, end] = promptTextPositions(tr.doc, [selection.start, selection.end], 'before')
  // A selection made upward keeps its moving end at the top.
  const backward = editor.state.selection.anchor > editor.state.selection.head
  const next = TextSelection.create(tr.doc, backward ? end : start, backward ? start : end)
  editor.view.dispatch(tr.setSelection(next).scrollIntoView())
  return true
}
