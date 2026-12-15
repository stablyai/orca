import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  botChatOffersOpenInCenter,
  type BotChatTreeChat
} from '../../../../shared/bots/bot-chat-tree'

const mocks = vi.hoisted(() => ({
  openBotSession: vi.fn(),
  resolveWorkspaceAction: vi.fn()
}))

vi.mock('./bot-session-open', () => ({ openBotSession: mocks.openBotSession }))
vi.mock('./workspace-agent-target', () => ({
  resolveWorkspaceAction: mocks.resolveWorkspaceAction
}))

import { openBotChatInCenter } from './bot-chat-open-in-center'

const bot = makeTestBot()
const teammateAgent = makeTestBot({ id: 'bot-teammate' })

const chat = (extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
  chatId: 'chat-1',
  title: 'Pricing idea',
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: true,
  closedAt: 1,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  ...extra
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveWorkspaceAction.mockImplementation((agent, workspaceId) => ({
    agent: workspaceId === 'folder:teammate' ? teammateAgent : agent,
    workspaceId: workspaceId ?? 'folder:w1'
  }))
})

describe('botChatOffersOpenInCenter', () => {
  it('offers it for a closed chat only', () => {
    expect(botChatOffersOpenInCenter(chat())).toBe(true)
    expect(botChatOffersOpenInCenter(chat({ closed: false, closedAt: undefined }))).toBe(false)
  })

  it('leaves out a terminal-only run, which has no conversation', () => {
    expect(botChatOffersOpenInCenter(chat({ run: { automationId: 'a-1', runId: 'r-1' } }))).toBe(
      false
    )
  })
})

describe('openBotChatInCenter', () => {
  it('reopens the same closed chat as a tab through the shared bot chat open', () => {
    openBotChatInCenter(bot, chat())
    expect(mocks.openBotSession).toHaveBeenCalledTimes(1)
    expect(mocks.openBotSession).toHaveBeenCalledWith(bot, 'chat-1', 'folder:w1')
  })

  it('opens it in the workspace the panel is viewing, as that workspace’s agent', () => {
    openBotChatInCenter(bot, chat(), 'folder:teammate')
    expect(mocks.resolveWorkspaceAction).toHaveBeenCalledWith(bot, 'folder:teammate')
    expect(mocks.openBotSession).toHaveBeenCalledWith(teammateAgent, 'chat-1', 'folder:teammate')
  })

  it('does nothing for a chat that is still open', () => {
    openBotChatInCenter(bot, chat({ closed: false, closedAt: undefined }))
    expect(mocks.openBotSession).not.toHaveBeenCalled()
  })
})
