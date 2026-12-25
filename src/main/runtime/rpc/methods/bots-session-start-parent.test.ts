import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type * as BotChatParentModule from '../../../bots/bot-chat-parent'
import type * as BotChatSessionModule from '../../../bots/bot-chat-session'
import type * as BotChatTreeHostModule from '../../../bots/chat-tree/bot-chat-tree-host'
import type * as BotSessionTabShowModule from '../../../bots/bot-session-tab-show'
import type * as BotShareSessionStartModule from '../../../bots/team-share/bot-share-session-start'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'

const mocks = vi.hoisted(() => ({
  startBotSession: vi.fn(),
  openEmptyBotChat: vi.fn(),
  showBotSessionTab: vi.fn(),
  resolveBotChatParentForNewChat: vi.fn(),
  startBotShareSession: vi.fn()
}))

vi.mock('../../../bots/team-share/bot-share-session-start', async (importOriginal) => {
  const actual = await importOriginal<typeof BotShareSessionStartModule>()
  return {
    ...actual,
    startBotShareSession: mocks.startBotShareSession
  }
})

vi.mock('../../../bots/bot-chat-session', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatSessionModule>()
  return {
    ...actual,
    startBotSession: mocks.startBotSession
  }
})

vi.mock('../../../bots/chat-tree/bot-chat-tree-host', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatTreeHostModule>()
  return {
    ...actual,
    openEmptyBotChat: mocks.openEmptyBotChat
  }
})

vi.mock('../../../bots/bot-session-tab-show', async (importOriginal) => {
  const actual = await importOriginal<typeof BotSessionTabShowModule>()
  return {
    ...actual,
    showBotSessionTab: mocks.showBotSessionTab
  }
})

vi.mock('../../../bots/bot-chat-parent', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatParentModule>()
  return {
    ...actual,
    resolveBotChatParentForNewChat: mocks.resolveBotChatParentForNewChat
  }
})

import { BOT_METHODS } from './bots'

const startMethod = BOT_METHODS.find((m) => m.name === 'bots.session.start')!

const bot: Bot = {
  id: 'bot-planner',
  name: 'Planner',
  hostId: 'local',
  folder: 'planner',
  folderWorkspaceId: 'fw-planner',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: '00000000-0000-4000-8000-000000000001',
  createdAt: 1,
  updatedAt: 1
}

function expectSessionId(result: unknown): string {
  if (
    typeof result !== 'object' ||
    result === null ||
    !('sessionId' in result) ||
    typeof result.sessionId !== 'string'
  ) {
    throw new Error(`Expected { sessionId: string }, received ${JSON.stringify(result)}`)
  }
  return result.sessionId
}

function makeRuntime() {
  const parents = new Map<string, string>()
  const events: string[] = []
  const db = {
    botChatParents: {
      setBotChatParent: vi.fn((botId: string, chatId: string, parentChatId: string | null) => {
        events.push(`setParent:${botId}:${chatId}:${parentChatId ?? 'null'}`)
        if (parentChatId === null) {
          parents.delete(chatId)
        } else {
          parents.set(chatId, parentChatId)
        }
      }),
      listBotChatParentsForBot: vi.fn(() => new Map(parents))
    }
  }
  const notifyBotsChanged = vi.fn(() => {
    events.push('notifyBotsChanged')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal OrcaRuntimeService test stub covering only bots and orchestration DB methods read by bots.session.start
  const runtime = {
    bots: {
      assertEnabled: vi.fn(),
      list: () => [bot]
    },
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => null,
    notifyBotsChanged
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext test stub supplying only runtime for handler invocation
  const context = { runtime } as unknown as RpcContext
  return { runtime, context, db, parents, events, notifyBotsChanged }
}

describe('bots.session.start with parentChatId', () => {
  beforeEach(() => {
    mocks.startBotSession.mockReset()
    mocks.openEmptyBotChat.mockReset()
    mocks.showBotSessionTab.mockReset()
    mocks.resolveBotChatParentForNewChat.mockReset()
    mocks.startBotShareSession.mockReset()
  })

  it('persists parentChatId before startBotSession, skips empty chat reuse, and notifies chats changed', async () => {
    const { context, parents, events, notifyBotsChanged } = makeRuntime()
    const parentId = '00000000-0000-4000-8000-000000000001'
    mocks.resolveBotChatParentForNewChat.mockResolvedValue(parentId)
    mocks.showBotSessionTab.mockResolvedValue(undefined)
    mocks.startBotSession.mockImplementation(async (_rt, _bot, opts: { sessionId: string }) => {
      // Parent link must already exist in DB before session publication to avoid top-level flicker.
      expect(parents.get(opts.sessionId)).toBe(parentId)
      events.push(`startBotSession:${opts.sessionId}`)
      return opts.sessionId
    })

    const sessionId = expectSessionId(
      await startMethod.handler(
        { botId: bot.id, agent: bot.agent, parentChatId: parentId },
        context
      )
    )

    expect(sessionId).toBeTruthy()
    expect(mocks.openEmptyBotChat).not.toHaveBeenCalled()
    expect(mocks.showBotSessionTab).toHaveBeenCalledWith(expect.anything(), bot, sessionId, {
      activate: true
    })
    expect(parents.get(sessionId)).toBe(parentId)
    expect(notifyBotsChanged).toHaveBeenCalledWith({ botIds: [bot.id], kinds: ['chats'] })
    expect(events).toEqual([
      `setParent:${bot.id}:${sessionId}:${parentId}`,
      `startBotSession:${sessionId}`,
      'notifyBotsChanged'
    ])
  })

  it('rolls back parentChatId when startBotSession fails', async () => {
    const { context, parents, notifyBotsChanged } = makeRuntime()
    const parentId = '00000000-0000-4000-8000-000000000002'
    mocks.resolveBotChatParentForNewChat.mockResolvedValue(parentId)
    mocks.startBotSession.mockRejectedValue(new Error('launch_failed'))

    await expect(
      startMethod.handler({ botId: bot.id, agent: bot.agent, parentChatId: parentId }, context)
    ).rejects.toThrow('launch_failed')

    expect(parents.size).toBe(0)
    expect(notifyBotsChanged).not.toHaveBeenCalled()
  })

  it('does not reuse an empty sub-chat when starting a top-level chat without parentChatId', async () => {
    const { context, parents } = makeRuntime()
    const subChatId = '00000000-0000-4000-8000-000000000010'
    const topChatId = '00000000-0000-4000-8000-000000000020'
    parents.set(subChatId, '00000000-0000-4000-8000-000000000001')

    let capturedFilter: ((chatId: string) => boolean) | undefined
    mocks.showBotSessionTab.mockResolvedValue(undefined)
    mocks.openEmptyBotChat.mockImplementation(async (_host, _bot, filter) => {
      capturedFilter = filter
      return null
    })
    mocks.startBotSession.mockResolvedValue(topChatId)

    const sessionId = expectSessionId(
      await startMethod.handler({ botId: bot.id, agent: bot.agent }, context)
    )

    expect(sessionId).toBe(topChatId)
    expect(capturedFilter).toBeDefined()
    expect(capturedFilter!(subChatId)).toBe(false)
    expect(capturedFilter!(topChatId)).toBe(true)
  })

  it('rejects parentChatId for shared bot callers before calling startBotShareSession', async () => {
    const { runtime } = makeRuntime()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal shared-caller RpcContext stub with bot-share callerScope
    const sharedContext = {
      runtime,
      callerScope: {
        kind: 'bot-share',
        botId: bot.id,
        accountId: 'acct-teammate'
      }
    } as unknown as RpcContext

    await expect(
      startMethod.handler(
        {
          botId: bot.id,
          agent: bot.agent,
          parentChatId: '00000000-0000-4000-8000-000000000001'
        },
        sharedContext
      )
    ).rejects.toThrow(/shared/i)
    expect(mocks.startBotShareSession).not.toHaveBeenCalled()
  })

  it('starts a new top-level chat if an empty candidate becomes nested during async openEmptyBotChat lookup', async () => {
    const { context, parents } = makeRuntime()
    const racedChatId = '00000000-0000-4000-8000-000000000030'
    const freshTopChatId = '00000000-0000-4000-8000-000000000031'

    mocks.showBotSessionTab.mockResolvedValue(undefined)
    mocks.openEmptyBotChat.mockImplementation(async (_host, _bot, filter) => {
      // Initially top-level when snapshot was taken; another request nests it during the async lookup.
      expect(filter(racedChatId)).toBe(true)
      parents.set(racedChatId, '00000000-0000-4000-8000-000000000001')
      return racedChatId
    })
    mocks.startBotSession.mockResolvedValue(freshTopChatId)

    const sessionId = expectSessionId(
      await startMethod.handler({ botId: bot.id, agent: bot.agent }, context)
    )

    expect(sessionId).toBe(freshTopChatId)
    expect(mocks.startBotSession).toHaveBeenCalledTimes(1)
    expect(mocks.showBotSessionTab).not.toHaveBeenCalledWith(expect.anything(), bot, racedChatId)
  })
})
