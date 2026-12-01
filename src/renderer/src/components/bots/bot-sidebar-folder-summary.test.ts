import { expect, it } from 'vitest'
import type { BotPreviewFacts } from '../../../../shared/bots/bot-collapsed-preview'
import type { BotSidebarFolder } from '../../../../shared/bots/bot-sidebar-folders'
import {
  summarizeBotSidebarFolders,
  type BotSidebarFolderSummaryBot
} from './bot-sidebar-folder-summary'

const bot = (id: string): BotSidebarFolderSummaryBot => ({
  id,
  hostId: 'local',
  name: id,
  avatar: null
})

it('totals a folder with its descendants and ignores placements outside the tree', () => {
  const folders = [
    { id: 'work', name: 'Work', parentId: null },
    { id: 'clients', name: 'Clients', parentId: 'work' },
    { id: 'personal', name: 'Personal', parentId: null }
  ] satisfies BotSidebarFolder[]
  const facts = new Map<string, BotPreviewFacts & { bot: BotSidebarFolderSummaryBot }>([
    [
      'local/lead',
      { status: 'working', unread: true, paused: false, attention: true, bot: bot('lead') }
    ],
    [
      'local/reviewer',
      { status: 'failed', unread: false, paused: false, attention: true, bot: bot('reviewer') }
    ],
    ['local/reader', { status: 'monitoring', unread: true, paused: false, bot: bot('reader') }],
    ['local/orphan', { status: 'working', unread: false, paused: false, bot: bot('orphan') }]
  ])

  const summaries = summarizeBotSidebarFolders(
    folders,
    {
      'local/lead': 'work',
      'local/reviewer': 'clients',
      'local/reader': 'personal',
      'local/orphan': 'missing'
    },
    facts
  )

  expect(summaries.get('work')).toMatchObject({
    memberCount: 2,
    workingCount: 1,
    attentionCount: 2,
    unreadCount: 1
  })
  expect(summaries.get('clients')?.bots.map(({ id }) => id)).toEqual(['reviewer'])
  expect(summaries.get('personal')).toMatchObject({
    memberCount: 1,
    workingCount: 1,
    unreadCount: 1
  })
})
