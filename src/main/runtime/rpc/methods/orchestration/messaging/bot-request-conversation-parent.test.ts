import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type * as BotChatSessionModule from '../../../../../bots/bot-chat-session'
import type * as BotSessionTabShowModule from '../../../../../bots/bot-session-tab-show'
import type * as BotChatParentModule from '../../../../../bots/bot-chat-parent'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

const mocks = vi.hoisted(() => ({
  startBotSession: vi.fn(),
  closeBotSession: vi.fn(),
  requireStructuredHost: vi.fn(),
  showBotSessionTab: vi.fn(),
  resolveBotChatParentForNewChat: vi.fn()
}))

vi.mock('../../../../../bots/bot-chat-session', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatSessionModule>()
  return {
    ...actual,
    startBotSession: mocks.startBotSession,
    closeBotSession: mocks.closeBotSession,
    requireStructuredHost: mocks.requireStructuredHost
  }
})

vi.mock('../../../../../bots/bot-session-tab-show', async (importOriginal) => {
  const actual = await importOriginal<typeof BotSessionTabShowModule>()
  return {
    ...actual,
    showBotSessionTab: mocks.showBotSessionTab
  }
})

vi.mock('../../../../../bots/bot-chat-parent', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatParentModule>()
  return {
    ...actual,
    resolveBotChatParentForNewChat: mocks.resolveBotChatParentForNewChat
  }
})

import { admitInNewChat } from './bot-request-conversation'

const PARENT_ID = '00000000-0000-4000-8000-000000000002'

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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotRequestRecord fixture for admitInNewChat ordering tests
const record = {
  fromBotId: 'bot-planner',
  fromBotName: 'Planner',
  toBotId: 'bot-planner',
  toBotName: 'Planner',
  purpose: 'handoff',
  depth: 0,
  askers: [{ kind: 'owner' }],
  askedBy: null,
  request: 'Do task',
  conversation: []
} as unknown as BotRequestRecord

function makeRuntime(options: { failSetParent?: boolean; failClearParent?: boolean } = {}) {
  const parents = new Map<string, string>()
  const events: string[] = []
  const db = {
    botChatParents: {
      setBotChatParent: vi.fn((botId: string, chatId: string, parentChatId: string | null) => {
        events.push(`setParent:${botId}:${parentChatId ?? 'null'}`)
        if (options.failSetParent && parentChatId !== null) {
          throw new Error('db_write_failed')
        }
        if (options.failClearParent && parentChatId === null) {
          throw new Error('db_clear_failed')
        }
        if (parentChatId === null) {
          parents.delete(chatId)
        } else {
          parents.set(chatId, parentChatId)
        }
      })
    }
  }
  const notifyBotsChanged = vi.fn(() => {
    events.push('notifyBotsChanged')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal OrcaRuntimeService stub exposing only DB and change notification hooks used by admitInNewChat
  const runtime = {
    getOrchestrationDb: () => db,
    notifyBotsChanged
  } as unknown as OrcaRuntimeService
  return { runtime, db, parents, events, notifyBotsChanged }
}

describe('admitInNewChat parent persistence ordering and rollback', () => {
  beforeEach(() => {
    mocks.startBotSession.mockReset()
    mocks.closeBotSession.mockReset()
    mocks.requireStructuredHost.mockReset()
    mocks.showBotSessionTab.mockReset()
    mocks.resolveBotChatParentForNewChat.mockReset()
    mocks.resolveBotChatParentForNewChat.mockResolvedValue(PARENT_ID)
    mocks.closeBotSession.mockResolvedValue(undefined)
    mocks.showBotSessionTab.mockResolvedValue(undefined)
    mocks.requireStructuredHost.mockResolvedValue({
      setUserConversationName: vi.fn().mockResolvedValue(undefined)
    })
  })

  it('persists parent before startBotSession and reservation.admit', async () => {
    const { runtime, parents, events } = makeRuntime()
    let startedSessionId: string | undefined
    mocks.startBotSession.mockImplementation(async (_rt, _bot, opts: { sessionId?: string }) => {
      expect(opts.sessionId).toBeTruthy()
      startedSessionId = opts.sessionId
      expect(parents.get(opts.sessionId!)).toBe(PARENT_ID)
      events.push('startBotSession')
      return opts.sessionId!
    })
    const admit = vi.fn(() => {
      expect(startedSessionId).toBeTruthy()
      expect(parents.get(startedSessionId!)).toBe(PARENT_ID)
      events.push('admit')
      return { sent: true, receipt: { ok: true } }
    })
    const release = vi.fn()

    await admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
      parent: { raw: PARENT_ID, callerSessionId: null },
      reserve: () => ({ kind: 'reserved' }),
      admit,
      release
    })

    expect(release).not.toHaveBeenCalled()
    expect(events.indexOf(`setParent:${bot.id}:${PARENT_ID}`)).toBeLessThan(
      events.indexOf('startBotSession')
    )
    expect(events.indexOf('startBotSession')).toBeLessThan(events.indexOf('admit'))
  })

  it('releases reservation without admitting when setBotChatParent throws', async () => {
    const { runtime } = makeRuntime({ failSetParent: true })
    const admit = vi.fn()
    const release = vi.fn()

    await expect(
      admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
        parent: { raw: PARENT_ID, callerSessionId: null },
        reserve: () => ({ kind: 'reserved' }),
        admit,
        release
      })
    ).rejects.toThrow('db_write_failed')

    expect(mocks.startBotSession).not.toHaveBeenCalled()
    expect(admit).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('clears parent link when startBotSession fails, admit throws, or admit returns sent=false', async () => {
    // 1. startBotSession fails
    {
      const { runtime, parents } = makeRuntime()
      mocks.startBotSession.mockRejectedValueOnce(new Error('start_failed'))
      const release = vi.fn()
      await expect(
        admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
          parent: { raw: PARENT_ID, callerSessionId: null },
          reserve: () => ({ kind: 'reserved' }),
          admit: vi.fn(),
          release
        })
      ).rejects.toThrow('start_failed')
      expect(parents.size).toBe(0)
      expect(release).toHaveBeenCalledTimes(1)
    }

    // 2. reservation.admit throws
    {
      const { runtime, parents } = makeRuntime()
      mocks.startBotSession.mockImplementationOnce(
        async (_rt, _bot, opts: { sessionId?: string }) => opts.sessionId ?? 'fallback-id'
      )
      const release = vi.fn()
      await expect(
        admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
          parent: { raw: PARENT_ID, callerSessionId: null },
          reserve: () => ({ kind: 'reserved' }),
          admit: () => {
            throw new Error('admit_failed')
          },
          release
        })
      ).rejects.toThrow('admit_failed')
      expect(parents.size).toBe(0)
      expect(release).toHaveBeenCalledTimes(1)
      expect(mocks.closeBotSession).toHaveBeenCalledTimes(1)
    }

    // 3. reservation.admit returns sent=false (blocked duplicate)
    {
      const { runtime, parents } = makeRuntime()
      mocks.startBotSession.mockImplementationOnce(
        async (_rt, _bot, opts: { sessionId?: string }) => opts.sessionId ?? 'fallback-id'
      )
      const release = vi.fn()
      const res = await admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
        parent: { raw: PARENT_ID, callerSessionId: null },
        reserve: () => ({ kind: 'reserved' }),
        admit: () => ({ sent: false, receipt: { duplicate: true } }),
        release
      })
      expect(res).toEqual({ duplicate: true })
      expect(parents.size).toBe(0)
      expect(release).toHaveBeenCalledTimes(1)
      expect(mocks.closeBotSession).toHaveBeenCalledTimes(2)
    }
  })

  it('still releases reservation, closes session, and preserves original error if clearing parent throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1. startBotSession fails and clearParent throws
      {
        const { runtime } = makeRuntime({ failClearParent: true })
        mocks.startBotSession.mockRejectedValueOnce(new Error('start_failed'))
        const release = vi.fn()
        await expect(
          admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
            parent: { raw: PARENT_ID, callerSessionId: null },
            reserve: () => ({ kind: 'reserved' }),
            admit: vi.fn(),
            release
          })
        ).rejects.toThrow('start_failed')
        expect(release).toHaveBeenCalledTimes(1)
      }

      // 2. admit throws and clearParent throws
      {
        const { runtime } = makeRuntime({ failClearParent: true })
        mocks.startBotSession.mockImplementationOnce(
          async (_rt, _bot, opts: { sessionId?: string }) => opts.sessionId ?? 'fallback-id'
        )
        const release = vi.fn()
        await expect(
          admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
            parent: { raw: PARENT_ID, callerSessionId: null },
            reserve: () => ({ kind: 'reserved' }),
            admit: () => {
              throw new Error('admit_failed')
            },
            release
          })
        ).rejects.toThrow('admit_failed')
        expect(release).toHaveBeenCalledTimes(1)
        expect(mocks.closeBotSession).toHaveBeenCalledTimes(1)
      }

      // 3. admit returns sent=false and clearParent throws
      {
        const { runtime } = makeRuntime({ failClearParent: true })
        mocks.startBotSession.mockImplementationOnce(
          async (_rt, _bot, opts: { sessionId?: string }) => opts.sessionId ?? 'fallback-id'
        )
        const release = vi.fn()
        const res = await admitInNewChat(runtime, bot, record, 'from', 'Sub-task', undefined, {
          parent: { raw: PARENT_ID, callerSessionId: null },
          reserve: () => ({ kind: 'reserved' }),
          admit: () => ({ sent: false, receipt: { duplicate: true } }),
          release
        })
        expect(res).toEqual({ duplicate: true })
        expect(release).toHaveBeenCalledTimes(1)
        expect(mocks.closeBotSession).toHaveBeenCalledTimes(2)
      }
    } finally {
      warn.mockRestore()
    }
  })
})
