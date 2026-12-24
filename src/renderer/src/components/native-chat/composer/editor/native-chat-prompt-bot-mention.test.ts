// @vitest-environment happy-dom
import { Node } from '@tiptap/core'
import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'
import {
  botMentionSpec,
  botMentionText,
  promptDocument
} from '../../../../../../shared/native-chat/input/composer/dom/bot-mention'
import { createPromptTextMapping } from '../../../../../../shared/native-chat/input/composer/dom/prompt-text'
import { nativeChatPromptPillKey } from './native-chat-prompt-pill-keys'
import { applyNativeChatMention } from './native-chat-composer-input'
import { nativeChatPromptPills, promptText } from './native-chat-prompt-document'
import {
  BOT_MENTION_NODE,
  promptTextContent,
  restorePromptBotMentions
} from './native-chat-prompt-document-text'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

const CLIENT = '[Bot: 4HC3](bot:00349ff4-aa@client:dd185177-ed26)'
const TEXT = `ask ${CLIENT} and [Bot: Local](bot:b1) and [Bot: Far](bot:b2@env-1) now`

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

describe('a bot mention on a paired computer in the composer', () => {
  it('becomes a pill and reads back as the exact token', () => {
    editor = new Editor({
      extensions: [StarterKit, ...nativeChatPromptPills],
      content: promptTextContent(TEXT)
    })
    expect(mentions(editor.state.doc)).toEqual([
      { id: '00349ff4-aa', name: '4HC3', chatId: '', server: '', client: 'dd185177-ed26' },
      { id: 'b1', name: 'Local', chatId: '', server: '', client: '' },
      { id: 'b2', name: 'Far', chatId: '', server: 'env-1', client: '' }
    ])
    expect(promptText(editor.state.doc)).toBe(TEXT)
  })

  it('is restored to a pill from a draft that saved it as text', () => {
    const restored = restorePromptBotMentions({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }]
    })
    editor = new Editor({ extensions: [StarterKit, ...nativeChatPromptPills], content: restored })
    expect(mentions(editor.state.doc)[0]).toMatchObject({ client: 'dd185177-ed26' })
    expect(promptText(editor.state.doc)).toBe(TEXT)
  })
})

describe('a bot picked under @ right after a CJK word', () => {
  it('goes in with its separating space as one undo step', () => {
    const typed = '请@Lo'
    editor = new Editor({ extensions: [StarterKit, ...nativeChatPromptPills] })
    editor.commands.insertContent(typed)
    const input = createNativeChatPromptInput({
      editor,
      scopeKey: undefined,
      adopted: { current: undefined },
      applyPosition: () => {},
      textPositions: createPromptTextPositionTracking(),
      hasUserCaret: () => false
    })
    const picked = applyNativeChatMention(input, typed, typed.length, '', '[Bot: Local](bot:b1)')
    input.value = picked.draft

    expect(promptText(editor.state.doc)).toBe('请 [Bot: Local](bot:b1) ')
    editor.commands.undo()
    expect(promptText(editor.state.doc)).toBe(typed)
  })
})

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
