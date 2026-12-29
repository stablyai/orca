import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { ReviewNotesSendMenuContent } from './ReviewNotesSendMenuContent'

const WORKTREE_ID = 'repo-1::/tmp/repo-1'
const NOW = Date.now()

function makeChat(chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 5 * 60_000,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

function botIdOf(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('botId' in params)) {
    return null
  }
  return typeof params.botId === 'string' ? params.botId : null
}

function stubDispatchingBots(): void {
  const bots = [
    makeTestBot({ id: 'bot-reviewer', name: 'Reviewer', avatar: '🧐' }),
    makeTestBot({ id: 'bot-builder', name: 'Builder', avatar: '🤖' })
  ]
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  stubBots(bots, undefined, {
    handlers: {
      'bots.chatTree': (params) => {
        const reviewer = botIdOf(params) === 'bot-reviewer'
        return {
          chats: reviewer
            ? [
                makeChat('chat-needs-you', {
                  title: 'PR #89475 review',
                  live: 'needs-you',
                  lastActiveAt: NOW - 2 * 60_000
                }),
                makeChat('chat-closed', { title: 'Migration spike', closed: true })
              ]
            : [
                makeChat('chat-replying', {
                  title: 'Fix diff notes forwarding',
                  live: 'replying',
                  lastActiveAt: NOW - 60_000
                }),
                makeChat('chat-idle', {
                  title: 'Rename workspace card',
                  lastActiveAt: NOW - 18 * 60_000
                })
              ],
          workspaceChats: {},
          workspaceChatsByHost: {
            [`local\0${WORKTREE_ID}`]: reviewer ? 'chat-needs-you' : 'chat-replying'
          }
        }
      }
    }
  })
}

export const botChats = defineFixture({
  width: 360,
  setup: stubDispatchingBots,
  render: () => (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Send notes</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <ReviewNotesSendMenuContent
          worktreeId={WORKTREE_ID}
          groupId=""
          prompt={'Review note on src/main.ts:12\n\n```\nconst x = 1\n```'}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
})
