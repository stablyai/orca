import { afterEach, describe, expect, it } from 'vitest'
import {
  draftWithReturnedMessage,
  readBotViewDraft,
  resetBotViewDraftsForTests,
  returnBotViewDraft,
  writeBotViewDraft
} from './bot-view-drafts'

afterEach(resetBotViewDraftsForTests)

describe('bot view drafts', () => {
  it('puts a failed message ahead of what was typed since', () => {
    expect(draftWithReturnedMessage('', 'first')).toBe('first')
    expect(draftWithReturnedMessage('second', 'first')).toBe('first\n\nsecond')
  })

  it('keeps a returned message for a chat whose composer is gone', () => {
    writeBotViewDraft('host/a', 'typed meanwhile')
    returnBotViewDraft('host/a', 'failed message')
    returnBotViewDraft('host/b', 'other chat')
    expect(readBotViewDraft('host/a')).toBe('failed message\n\ntyped meanwhile')
    expect(readBotViewDraft('host/b')).toBe('other chat')
  })

  it('forgets a chat whose draft is cleared', () => {
    writeBotViewDraft('host/a', 'x')
    writeBotViewDraft('host/a', '')
    expect(readBotViewDraft('host/a')).toBe('')
  })
})
