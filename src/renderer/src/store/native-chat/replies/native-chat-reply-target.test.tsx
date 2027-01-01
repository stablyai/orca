// @vitest-environment happy-dom
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cancelNativeChatReplyTarget,
  createNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  nativeChatReplyTargetFromSentText,
  readNativeChatReplyTarget,
  setNativeChatReplyTarget,
  settleNativeChatReplySend,
  subscribeToNativeChatReplyTarget
} from './native-chat-reply-target'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { setNativeChatComposerDraftOwnerResolver } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  nativeChatReplyExcerpt,
  nativeChatReplyQuoteOf,
  withNativeChatReplyContext
} from './native-chat-reply-quote'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  setNativeChatComposerDraftOwnerResolver(() => undefined)
  clearNativeChatComposerDraftsForTests()
})
afterEach(() => cleanup())

describe('reply quotes', () => {
  it.each([
    [
      'CRLF code followed by a prose heading',
      '```env\r\n# DEBUG=true\r\n```\r\n## Next',
      '# DEBUG=true\nNext'
    ],
    [
      'a list item whose unclosed fence ends with the item',
      '- Config\n  ```env\n  # DEBUG=true\n\n## After\n- item',
      'Config\n  # DEBUG=true\n\nAfter\nitem'
    ],
    [
      'a traceback underline that is not a fence',
      'Traceback:\n    run()\n    ~~~^^\n## Tried\n- reinstall',
      'Traceback:\n    run()\n    ~~~^^\nTried\nreinstall'
    ],
    ['an indented first code line', '\n```py\n\n    return 1\n```\n', '    return 1'],
    ['an indented first prose line', '\n    Hello\n  there', 'Hello\n  there']
  ])('keeps code as written and cleans prose in an excerpt with %s', (_case, source, excerpt) => {
    expect(nativeChatReplyExcerpt(source)).toBe(excerpt)
  })

  it('reads quoted code back unchanged, with its indentation and leading ">" lines', () => {
    const excerpt = nativeChatReplyExcerpt('```diff\n    > old\n\n> new\n>\n>> nested\n```')
    expect(excerpt).toBe('    > old\n\n> new\n>\n>> nested')
    const sent = withNativeChatReplyContext('Why?', { author: 'user', excerpt }, 'Claude')
    expect(nativeChatReplyQuoteOf(sent)).toMatchObject({ excerpt, rest: 'Why?' })
  })

  it('splits a sent reply back into the words and a reply that keeps its quote but names no message', () => {
    const sent = withNativeChatReplyContext(
      'Why blue?',
      { author: 'agent', excerpt: 'Updated the cards.' },
      'Claude'
    )
    const { rest, target } = nativeChatReplyTargetFromSentText(sent)
    expect(rest).toBe('Why blue?')
    expect(target).toMatchObject({
      messageId: '',
      author: 'agent',
      agentLabel: 'Claude',
      excerpt: 'Updated the cards.'
    })
    // Sent again unchanged, it keeps the agent it was written for.
    expect(withNativeChatReplyContext(rest, target, 'Codex')).toBe(sent)
    // The user's own indentation survives the round trip.
    const code = withNativeChatReplyContext('    first()\n    second()', target, 'Codex')
    expect(nativeChatReplyTargetFromSentText(code).rest).toBe('    first()\n    second()')
  })

  it('reads text as a reply only with a quote line, and keeps the words exactly as typed', () => {
    expect(nativeChatReplyQuoteOf('> Replying to my earlier message:\n\nWhy?')).toBeNull()
    const empty = withNativeChatReplyContext('Why?', { author: 'user', excerpt: '' }, 'Claude')
    expect(nativeChatReplyQuoteOf(empty)?.rest).toBe('Why?')
    const crlf = withNativeChatReplyContext(
      'first\r\nsecond',
      { author: 'user', excerpt: 'Old.' },
      'Claude'
    )
    expect(nativeChatReplyQuoteOf(crlf)?.rest).toBe('first\r\nsecond')
  })
})

it('keeps an unsent reply, and the group member it is for, across a window reload', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const reload = async (): Promise<void> => {
    flushNativeChatComposerDrafts()
    await nativeChatComposerDraftWritesSettled()
    resetNativeChatReplyTargetsForTests()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(storage)
    await hydrateNativeChatComposerDrafts()
  }
  await reload()
  const reply = createNativeChatReplyTarget({
    messageId: 'message-1',
    author: 'agent',
    text: 'Shall I do it?',
    botId: 'tom',
    botName: 'Tom'
  })
  setNativeChatReplyTarget('bot-group:room-1', reply)
  setNativeChatReplyTarget('agent-session:chat-1', reply)
  await reload()
  expect(readNativeChatReplyTarget('bot-group:room-1')).toEqual(reply)
  expect(readNativeChatReplyTarget('bot-group:room-2')).toBeNull()
  expect(cancelNativeChatReplyTarget('agent-session:chat-1')).toBe(true)
  await reload()
  expect(readNativeChatReplyTarget('agent-session:chat-1')).toBeNull()

  // Another window replaces the reply: the copy read back here must not address the old bot.
  const room = 'bot-group:room-1'
  const dropped = new Promise<void>((resolve) => {
    subscribeToNativeChatReplyTarget(room, resolve)
  })
  const replaced = { ...reply, id: 'other-window', groupBotId: 'sara' }
  await storage.write(`reply-target:${room}`, {
    text: JSON.stringify(replaced),
    images: [],
    savedAt: 1
  })
  const otherWindow = new BroadcastChannel('orca-native-chat-composer-drafts')
  otherWindow.postMessage({ scopeKey: `reply-target:${room}` })
  await dropped
  otherWindow.close()
  expect(readNativeChatReplyTarget(room)).toBeNull()

  // Sending the shared words here ends the reply saved with them.
  settleNativeChatReplySend(room)
  await reload()
  expect(readNativeChatReplyTarget(room)).toBeNull()
})
