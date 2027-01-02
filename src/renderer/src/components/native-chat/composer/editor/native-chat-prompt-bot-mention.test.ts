// @vitest-environment happy-dom
import { Node } from '@tiptap/core'
import { DOMParser, DOMSerializer } from '@tiptap/pm/model'
import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, expect, it } from 'vitest'
import {
  botMentionSpec,
  botMentionText,
  promptDocument
} from '#shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '#shared/native-chat/input/composer/dom/prompt-text'
import { nativeChatPromptPillKey } from './native-chat-prompt-pill-keys'
import { NativeChatCollapsedPaste, promptText } from './native-chat-prompt-document'
import { promptTextIndex } from './markdown/native-chat-composer-text-index'
import { withTokenPillsAsText } from './native-chat-token-pills'
import {
  BOT_MENTION_NODE,
  COLLAPSED_PASTE_NODE,
  openingPromptContent
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'

let editor: Editor | undefined
afterEach(() => editor?.destroy())

function mentions(doc: Editor['state']['doc']): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  doc.descendants((node) => {
    if (node.type.name === BOT_MENTION_NODE) {
      found.push(node.attrs)
    }
  })
  return found
}

it('round-trips raw UTF-16 offsets and edits each mention as a single atom', () => {
  const local = '[Bot: Relay Scout](bot:b1)'
  const rest = [
    '[Bot: Relay Scout](bot-chat:b1/c1)',
    '[Bot: Relay Scout](bot:b1@s1)',
    '[Bot: Relay Scout](bot:b1@client:i1)',
    String.raw`[Bot: A\[B\]\\C](bot:b2)`,
    '',
    ''
  ].join('\n')
  const raw = `😀 ${local} @Name\n${rest}`
  editor = new Editor({
    extensions: [StarterKit, Node.create(botMentionSpec)],
    content: promptDocument(raw)
  })
  const { promptText, promptTextOffset, promptTextPosition } = createPromptTextMapping((node) =>
    botMentionText(node.attrs)
  )
  const { doc } = editor.state
  expect(mentions(doc)).toHaveLength(5)
  expect(promptText(doc)).toBe(raw)
  expect(promptTextPosition(doc, 4)).toBe(4)
  expect(promptTextPosition(doc, 4, 'after')).toBe(5)
  expect(promptTextOffset(doc, 5)).toBe(3 + local.length)
  expect(promptTextOffset(doc, promptTextPosition(doc, raw.length))).toBe(raw.length)
  editor.commands.setTextSelection(4)
  expect(nativeChatPromptPillKey(editor.view, 'ArrowRight')).toBe(true)
  expect(nativeChatPromptPillKey(editor.view, 'Backspace')).toBe(true)
  expect(promptText(editor.state.doc)).toBe(`😀  @Name\n${rest}`)
  editor.commands.undo()
  editor.commands.setTextSelection(4)
  expect(nativeChatPromptPillKey(editor.view, 'Delete')).toBe(true)
  expect(promptText(editor.state.doc)).toBe(`😀  @Name\n${rest}`)
})

it('preserves collapsed paste text across cross-editor HTML drag and older-schema draft restore', () => {
  const pasted = Array.from({ length: 12 }, (_, i) =>
    i === 1 ? '    indented line 2' : `line ${i + 1}`
  ).join('\n')
  const sourceDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'before ' },
          { type: COLLAPSED_PASTE_NODE, attrs: { text: pasted } },
          { type: 'text', text: ' after' }
        ]
      }
    ]
  }
  editor = new Editor({
    extensions: [StarterKit, NativeChatCollapsedPaste],
    content: sourceDoc
  })
  expect(promptText(editor.state.doc)).toBe(`before ${pasted} after`)

  // Markdown index stays active for surrounding text while treating the multiline card as opaque
  const index = promptTextIndex(editor.state.doc)
  expect(index?.text).toBe('before \uFFFC after')
  expect(index?.position('before \uFFFC '.length)).toBe(10)
  expect(editor.state.doc.textBetween(10, 15)).toBe('after')

  // Cross-editor HTML drag/drop: DOMSerializer -> DOMParser on another editor without local drag state
  const target = new Editor({ extensions: [StarterKit] })
  try {
    const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(
      editor.state.doc.content
    )
    const wrapper = document.createElement('div')
    wrapper.appendChild(fragment)
    const parsed = DOMParser.fromSchema(target.schema).parse(wrapper)
    expect(promptText(parsed)).toBe(`before ${pasted} after`)

    // Older build restore: saved JSON (withTokenPillsAsText) opens cleanly without COLLAPSED_PASTE_NODE
    const saved = withTokenPillsAsText(editor.getJSON())
    expect(JSON.stringify(saved)).not.toContain(COLLAPSED_PASTE_NODE)
    target.commands.setContent(openingPromptContent(saved, `before ${pasted} after`))
    expect(promptText(target.state.doc)).toBe(`before ${pasted} after`)
  } finally {
    target.destroy()
  }
})
