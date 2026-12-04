import { getSchema } from '@tiptap/core'
import { afterEach, expect, it } from 'vitest'
import { hydrateNativeChatComposerDrafts } from '../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../drafts/native-chat-composer-draft-storage'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { appendQuoteToChatDraft } from '../../drafts/native-chat-selection-quote-draft'
import { promptLeafText, promptText } from './native-chat-prompt-document'
import { openingPromptContent, QUOTE_NODE } from './native-chat-prompt-document-text'
import { serializePromptDocument } from './serialize-native-chat-prompt-document'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'

afterEach(clearNativeChatComposerDraftsForTests)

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

it('restores quotes added to a hidden chat while its text-only draft loads', async () => {
  const scope = 'hidden-quote-draft'
  const storage = createMemoryNativeChatComposerDraftStorage()
  await storage.write(scope, { text: '> typed by hand\n\n', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)

  const hydration = hydrateNativeChatComposerDrafts()
  appendQuoteToChatDraft(scope, '> first line\n>\n> second line\n\n')
  appendQuoteToChatDraft(scope, '> another quote\n\n')
  await hydration

  const { text, document } = readNativeChatComposerDraft(scope)
  const expected = '> typed by hand\n\n> first line\n>\n> second line\n\n> another quote\n\n'
  expect(text).toBe(expected)

  const extensions = nativeChatPromptExtensions()
  const schema = getSchema(extensions)
  const previousSchema = getSchema(extensions.filter((extension) => extension.name !== QUOTE_NODE))
  const restored = schema.nodeFromJSON(openingPromptContent(document, text))
  const restoredQuotes: string[] = []
  restored.descendants((node) => {
    if (node.type.name === QUOTE_NODE) {
      restoredQuotes.push(promptLeafText(node))
    }
  })

  expect(restoredQuotes).toEqual(['> first line\n>\n> second line', '> another quote'])
  expect(promptText(restored)).toBe(expected)
  expect(promptText(previousSchema.nodeFromJSON(document))).toBe(expected)
})
