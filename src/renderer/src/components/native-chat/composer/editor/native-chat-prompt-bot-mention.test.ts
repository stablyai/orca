// @vitest-environment happy-dom
import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'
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
      textPositions: createPromptTextPositionTracking()
    })
    const picked = applyNativeChatMention(input, typed, typed.length, '', '[Bot: Local](bot:b1)')
    input.value = picked.draft

    expect(promptText(editor.state.doc)).toBe('请 [Bot: Local](bot:b1) ')
    editor.commands.undo()
    expect(promptText(editor.state.doc)).toBe(typed)
  })
})
