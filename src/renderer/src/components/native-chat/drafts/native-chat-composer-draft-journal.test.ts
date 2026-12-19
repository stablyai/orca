// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import type { NativeChatCitation } from '../../../../../shared/native-chat/input/quotes/native-chat-citation'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  journalNativeChatComposerDraftChanges,
  MAX_JOURNAL_CHARS
} from './native-chat-composer-draft-journal'

const JOURNAL_KEY = 'orca:nativeChatComposerDraftJournal:v1'

function citation(snapshot: string): NativeChatCitation {
  return {
    groupId: 'group-1',
    sessionId: 'session-1',
    messageId: 'message-1',
    anchor: { block: 0, blocks: 1, lead: snapshot.slice(0, 200) },
    snapshot
  }
}

function unconfirmed(
  text: string,
  citations?: readonly NativeChatCitation[]
): UnconfirmedDraftChange {
  return {
    draft: { text, images: [], savedAt: 1, ...(citations ? { citations } : {}) },
    at: 1
  }
}

function journaled(): unknown {
  return JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? '[]')
}

describe('journalNativeChatComposerDraftChanges', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('keeps the quote sources while the whole draft fits', () => {
    const cited = citation('quoted words')
    journalNativeChatComposerDraftChanges(new Map([['scope', unconfirmed('words', [cited])]]))
    expect(journaled()).toEqual([
      {
        scopeKey: 'scope',
        at: 1,
        run: expect.any(String),
        draft: { text: 'words', images: [], savedAt: 1, citations: [cited] }
      }
    ])
  })

  it('journals the unsent words without their quote sources when only the sources do not fit', () => {
    const text = 'x'.repeat(MAX_JOURNAL_CHARS - 1000)
    const sources = [citation('y'.repeat(2000))]
    journalNativeChatComposerDraftChanges(new Map([['scope', unconfirmed(text, sources)]]))
    expect(journaled()).toEqual([
      { scopeKey: 'scope', at: 1, run: expect.any(String), draft: { text, images: [], savedAt: 1 } }
    ])
  })

  it('journals nothing when even the words alone do not fit', () => {
    journalNativeChatComposerDraftChanges(
      new Map([['scope', unconfirmed('x'.repeat(MAX_JOURNAL_CHARS))]])
    )
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull()
  })
})
