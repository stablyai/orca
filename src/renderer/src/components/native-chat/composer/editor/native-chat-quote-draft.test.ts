import { getSchema } from '@tiptap/core'
import { expect, it } from 'vitest'
import { promptText } from './native-chat-prompt-document'
import { openingPromptContent, QUOTE_NODE } from './native-chat-prompt-document-text'
import { serializePromptDocument } from './serialize-native-chat-prompt-document'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'

it('reopens a quoted draft in both the current and previous composer schemas', () => {
  const extensions = nativeChatPromptExtensions()
  const schema = getSchema(extensions)
  const previousSchema = getSchema(extensions.filter((extension) => extension.name !== QUOTE_NODE))
  const quote = '> first line\n>\n> second line'
  const text = `${quote}\n\nMy reply`
  const draft = schema.nodeFromJSON({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: QUOTE_NODE, attrs: { token: quote } }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'My reply' }] }
    ]
  })

  const stored = serializePromptDocument(draft.toJSON())
  const restored = schema.nodeFromJSON(openingPromptContent(stored, text))

  expect(promptText(previousSchema.nodeFromJSON(stored))).toBe(text)
  expect(promptText(restored)).toBe(text)
  expect(restored.firstChild?.firstChild?.type.name).toBe(QUOTE_NODE)
})
