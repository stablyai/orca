import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  clearBotItemFileNoteSourcesForTests,
  getActiveBotItemFileNoteSource,
  inheritActiveBotItemFileNoteSource,
  lookupBotItemFileNoteSource,
  rememberBotItemFileNoteSource,
  setActiveBotItemFileNoteSource
} from './bot-item-file-note-source'

describe('bot-item-file-note-source', () => {
  afterEach(() => {
    clearBotItemFileNoteSourcesForTests()
  })

  it('remembers and looks up a stamped path', () => {
    const source = {
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'item-1',
      title: 'Draft report',
      botWorktreeId: 'wt-bot',
      botWorktreePath: '/bots/cos'
    }
    rememberBotItemFileNoteSource('wt-bot', '/bots/cos/report.md', source)
    expect(lookupBotItemFileNoteSource('wt-bot', '/bots/cos/report.md')).toEqual(source)
    expect(lookupBotItemFileNoteSource('wt-bot', '/bots/cos/other.md')).toBeNull()
  })

  it('inherits the active item only for paths inside the bot folder', () => {
    setActiveBotItemFileNoteSource({
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'item-1',
      botWorktreeId: 'wt-bot',
      botWorktreePath: '/bots/cos'
    })
    expect(getActiveBotItemFileNoteSource()?.itemUid).toBe('item-1')
    expect(inheritActiveBotItemFileNoteSource('wt-bot', '/bots/cos/notes.md')?.itemUid).toBe(
      'item-1'
    )
    expect(lookupBotItemFileNoteSource('wt-bot', '/bots/cos/notes.md')?.itemUid).toBe('item-1')
    expect(inheritActiveBotItemFileNoteSource('wt-bot', '/other/repo/file.md')).toBeNull()
  })

  it('clears the active source on null', () => {
    setActiveBotItemFileNoteSource({
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'item-1',
      botWorktreeId: 'wt-bot',
      botWorktreePath: '/bots/cos'
    })
    setActiveBotItemFileNoteSource(null)
    expect(getActiveBotItemFileNoteSource()).toBeNull()
    expect(inheritActiveBotItemFileNoteSource('wt-bot', '/bots/cos/notes.md')).toBeNull()
  })
})
