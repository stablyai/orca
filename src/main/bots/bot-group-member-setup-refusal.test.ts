import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { refuse } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { assertFolderWorkspacePathUsable } from '../project-groups/folder-workspace-path-status'
import { resolveUncommittedStructuredCreate } from '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-precommit-refusal'
import { resolveKeyedFolderWorkspaceSelection } from '../runtime/workspaces/catalog/workspace-selector-candidates'
import { BotSessionRefusedError } from './bot-session-refused-error'
import { createBotGroup } from './bot-group-membership'
import { setup } from './bot-group-recovery.test-fixture'

const startBotSessionMock = vi.hoisted(() => vi.fn())
const closeMemberChatMock = vi.hoisted(() =>
  vi.fn(async (_runtime: unknown, _member: { botId: string }) => undefined)
)

vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: startBotSessionMock
}))

vi.mock('./bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: closeMemberChatMock
}))

function testBot(id: string, name: string, agent: Bot['agent'] = 'claude'): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('pre-commit workspace and folder refusal mapping', () => {
  it('preserves missing workspace and missing, non-directory, and unavailable folder reasons without leaking paths', async () => {
    const secretPath = '/tmp/secret-atlas-home'
    const missingWorkspace = await resolveUncommittedStructuredCreate(async () => {
      resolveKeyedFolderWorkspaceSelection(
        { folderWorkspaces: [], projectGroups: [], repos: [] },
        'id:folder:fw-atlas'
      )
      return { ok: true }
    }, 'claude')
    expect(missingWorkspace).toMatchObject({
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'workspaceMissing' }
      }
    })

    for (const [statusReason, refusalReason] of [
      ['missing', 'workspaceMissingFolder'],
      ['not-directory', 'workspaceAccessDenied'],
      ['unavailable', 'workspaceAccessDenied']
    ] as const) {
      const outcome = await resolveUncommittedStructuredCreate(async () => {
        assertFolderWorkspacePathUsable({
          path: secretPath,
          exists: false,
          reason: statusReason
        })
        return { ok: true }
      }, 'claude')
      expect(outcome).toMatchObject({
        refusal: {
          code: 'structured_agent_session_unsupported',
          details: { reason: refusalReason }
        }
      })
      if ('refusal' in outcome) {
        expect(outcome.refusal.message).not.toContain(secretPath)
        expect(JSON.stringify(outcome.refusal.details)).not.toContain(secretPath)
      }
    }
  })
})

describe('createBotGroup member rollback and attribution', () => {
  it('closes fulfilled siblings, saves no group, and attributes the first rejected member in input order', async () => {
    const closed: string[] = []
    let createdHome = false
    closeMemberChatMock.mockReset()
    closeMemberChatMock.mockImplementation(async (_runtime, member) => {
      closed.push(member.botId)
    })
    startBotSessionMock.mockReset()
    const bots = [
      testBot('b-0', 'Discord bot'),
      testBot('b-1', 'Perf bot'),
      testBot('b-2', 'Release notes'),
      testBot('b-3', 'QA bot')
    ]
    const { groups, store } = setup({
      bots: {
        assertEnabled: () => {},
        enabled: () => true,
        list: () => bots,
        createGroupHome: async () => {
          createdHome = true
          return { folder: 'group-ops', folderWorkspaceId: 'fw-group-ops' }
        }
      }
    })

    let resolveFirst!: (sessionId: string) => void
    let rejectSecond!: (error: unknown) => void
    const firstPending = new Promise<string>((resolve) => {
      resolveFirst = resolve
    })
    const secondPending = new Promise<string>((_resolve, reject) => {
      rejectSecond = reject
    })
    const missingWorkspaceRefusal = refuse(
      'structured_agent_session_unsupported',
      { reason: 'workspaceMissing' },
      'Unable to find this workspace.'
    )
    const inaccessibleRefusal = refuse(
      'structured_agent_session_unsupported',
      { reason: 'workspaceAccessDenied' },
      "Unable to access this workspace's folder."
    )

    let startedCount = 0
    let allStarted!: () => void
    const startedAll = new Promise<void>((resolve) => {
      allStarted = resolve
    })

    startBotSessionMock.mockImplementation((_runtime, bot: Bot, input: { sessionId?: string }) => {
      startedCount += 1
      if (startedCount === bots.length) {
        allStarted()
      }
      if (bot.id === 'b-0') {
        return firstPending
      }
      if (bot.id === 'b-1') {
        return secondPending
      }
      if (bot.id === 'b-2') {
        return Promise.resolve(input.sessionId ?? 's-2')
      }
      // Last bot rejects immediately, before b-1 rejects and before b-0 resolves.
      return Promise.reject(new BotSessionRefusedError(bot.agent, inaccessibleRefusal))
    })

    const pending = createBotGroup(groups, {
      name: 'Ops',
      botIds: bots.map((bot) => bot.id)
    })
    // Settle in reversed order so b-3 rejected first, then b-0 succeeds, then b-1 rejects.
    await startedAll
    resolveFirst('s-0')
    rejectSecond(new BotSessionRefusedError('claude', missingWorkspaceRefusal))

    let thrown: unknown
    try {
      await pending
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BotFailureError)
    if (thrown instanceof BotFailureError) {
      expect(thrown.data).toEqual({
        botFailure: { code: 'groupBotWorkspaceMissing', params: { name: 'Perf bot' } },
        botId: 'b-1',
        refusal: {
          code: 'structured_agent_session_unsupported',
          details: { reason: 'workspaceMissing' }
        }
      })
    }
    expect(closed).toEqual(['b-0', 'b-2'])
    expect(createdHome).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('scales start and rollback close operations linearly from N=5 to 10N=50 members', async () => {
    const measureRollback = async (memberCount: number) => {
      let starts = 0
      let closes = 0
      const bots = Array.from({ length: memberCount }, (_, index) =>
        testBot(`b-${index}`, `Bot ${index}`)
      )
      const { groups, store } = setup({
        bots: {
          assertEnabled: () => {},
          enabled: () => true,
          list: () => bots,
          createGroupHome: async () => ({
            folder: 'group-scale',
            folderWorkspaceId: 'fw-group-scale'
          })
        }
      })
      const refusal = refuse(
        'structured_agent_session_unsupported',
        { reason: 'workspaceMissingFolder' },
        "Unable to find this workspace's folder."
      )
      startBotSessionMock.mockReset()
      startBotSessionMock.mockImplementation(
        (_runtime, bot: Bot, input: { sessionId?: string }) => {
          starts += 1
          return bot.id === 'b-1'
            ? Promise.reject(new BotSessionRefusedError(bot.agent, refusal))
            : Promise.resolve(input.sessionId ?? `s-${bot.id}`)
        }
      )
      closeMemberChatMock.mockReset()
      closeMemberChatMock.mockImplementation(async () => {
        closes += 1
      })

      let thrown: unknown
      try {
        await createBotGroup(groups, {
          name: `Scale ${memberCount}`,
          botIds: bots.map((bot) => bot.id)
        })
      } catch (error) {
        thrown = error
      }
      return {
        starts,
        closes,
        totalOps: starts + closes,
        botId: thrown instanceof BotFailureError ? thrown.data.botId : undefined,
        savedCount: store.list().length
      }
    }

    const small = await measureRollback(5)
    const large = await measureRollback(50)

    expect(small).toEqual({ starts: 5, closes: 4, totalOps: 9, botId: 'b-1', savedCount: 0 })
    expect(large).toEqual({ starts: 50, closes: 49, totalOps: 99, botId: 'b-1', savedCount: 0 })
  })
})
