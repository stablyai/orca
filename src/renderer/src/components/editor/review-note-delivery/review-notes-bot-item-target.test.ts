import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  clearBotItemFileNoteSourcesForTests,
  rememberBotItemFileNoteSource
} from '@/components/bots/items/bot-item-file-note-source'

const commentOnBotItem = vi.hoisted(() => vi.fn())
const openFiles = vi.hoisted(
  () => [] as { worktreeId: string; filePath: string; sourceBotItem?: unknown }[]
)

vi.mock('@/components/bots/items/use-bot-items', () => ({
  commentOnBotItem
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ openFiles })
  }
}))

import { resolveNotesSendBotItemTarget, sendNotesToBotItem } from './review-notes-bot-item-target'

describe('review-notes-bot-item-target', () => {
  beforeEach(() => {
    clearBotItemFileNoteSourcesForTests()
    openFiles.length = 0
    commentOnBotItem.mockReset()
  })

  it('prefers the open tab stamp over the path registry', () => {
    rememberBotItemFileNoteSource('wt', '/bots/cos/a.md', {
      botId: 'registry-bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'registry-item',
      botWorktreeId: 'wt',
      botWorktreePath: '/bots/cos'
    })
    openFiles.push({
      worktreeId: 'wt',
      filePath: '/bots/cos/a.md',
      sourceBotItem: {
        botId: 'tab-bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        itemUid: 'tab-item',
        title: 'From tab'
      }
    })
    expect(resolveNotesSendBotItemTarget('wt', '/bots/cos/a.md')).toEqual({
      botId: 'tab-bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'tab-item',
      title: 'From tab'
    })
  })

  it('falls back to the path registry when the tab has no stamp', () => {
    rememberBotItemFileNoteSource('wt', '/bots/cos/a.md', {
      botId: 'registry-bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'registry-item',
      title: 'From registry',
      botWorktreeId: 'wt',
      botWorktreePath: '/bots/cos'
    })
    openFiles.push({ worktreeId: 'wt', filePath: '/bots/cos/a.md' })
    expect(resolveNotesSendBotItemTarget('wt', '/bots/cos/a.md')).toEqual({
      botId: 'registry-bot',
      hostId: LOCAL_EXECUTION_HOST_ID,
      itemUid: 'registry-item',
      title: 'From registry'
    })
  })

  it('posts plain owner comments and maps success', async () => {
    commentOnBotItem.mockResolvedValue({ eventId: 'e1' })
    const result = await sendNotesToBotItem(
      {
        botId: 'bot-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        itemUid: 'item-1'
      },
      'Note line 127: remove'
    )
    expect(result).toEqual({ status: 'sent' })
    expect(commentOnBotItem).toHaveBeenCalledWith(
      { id: 'bot-1', hostId: LOCAL_EXECUTION_HOST_ID },
      'item-1',
      'Note line 127: remove',
      [],
      undefined,
      undefined,
      true
    )
  })

  it('fails closed when the comment RPC rejects', async () => {
    commentOnBotItem.mockRejectedValue(new Error('offline'))
    const result = await sendNotesToBotItem(
      {
        botId: 'bot-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        itemUid: 'item-1'
      },
      'note'
    )
    expect(result).toEqual({ status: 'status-unavailable', code: 'runtime-unverifiable' })
  })
})
