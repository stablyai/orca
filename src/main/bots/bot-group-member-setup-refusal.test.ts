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
  it('preserves missing workspace, missing folder, and inaccessible folder reasons', async () => {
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

    const missingFolder = await resolveUncommittedStructuredCreate(async () => {
      assertFolderWorkspacePathUsable({
        path: '/tmp/atlas',
        exists: false,
        reason: 'missing'
      })
      return { ok: true }
    }, 'claude')
    expect(missingFolder).toMatchObject({
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'workspaceMissingFolder' }
      }
    })

    const unavailableFolder = await resolveUncommittedStructuredCreate(async () => {
      assertFolderWorkspacePathUsable({
        path: '/tmp/atlas',
        exists: false,
        reason: 'unavailable'
      })
      return { ok: true }
    }, 'claude')
    expect(unavailableFolder).toMatchObject({
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'workspaceAccessDenied' }
      }
    })
  })

  it('never blames agent startup or suggests a new chat for unclassified resting bot refusals', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unclassified = await resolveUncommittedStructuredCreate(async () => {
      throw new Error('unexpected_lookup_fault')
    }, 'claude').finally(() => warn.mockRestore())
    if (!('refusal' in unclassified)) {
      throw new Error('expected refusal')
    }
    const restingError = new BotSessionRefusedError('claude', unclassified.refusal, {
      atRest: true
    })
    expect(restingError.message).toBe('Unable to set up this bot chat. Try again.')
    expect(restingError.message).not.toContain('Claude')
    expect(restingError.message).not.toContain('Start a new chat')
  })
})

describe('createBotGroup member rollback and attribution', () => {
  it('closes fulfilled siblings, saves no group, and attributes the first rejected member in input order', async () => {
    startBotSessionMock.mockReset()
    closeMemberChatMock.mockReset()
    const createGroupHome = vi.fn(async () => ({
      folder: 'group-ops',
      folderWorkspaceId: 'fw-group-ops'
    }))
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
        createGroupHome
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
      return Promise.reject(
        new BotSessionRefusedError(bot.agent, inaccessibleRefusal, { atRest: true })
      )
    })

    const pending = createBotGroup(groups, {
      name: 'Ops',
      botIds: bots.map((bot) => bot.id)
    })
    // Settle in reversed order so b-3 rejected first, then b-0 succeeds, then b-1 rejects.
    await startedAll
    resolveFirst('s-0')
    rejectSecond(new BotSessionRefusedError('claude', missingWorkspaceRefusal, { atRest: true }))

    let thrown: unknown
    try {
      await pending
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BotFailureError)
    const failure = thrown as BotFailureError
    expect(failure.message).toBe("Unable to find Perf bot's workspace.")
    expect(failure.data).toEqual({
      botFailure: { code: 'groupBotWorkspaceMissing', params: { name: 'Perf bot' } },
      botId: 'b-1',
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'workspaceMissing' }
      }
    })
    expect(closeMemberChatMock).toHaveBeenCalledTimes(2)
    expect(closeMemberChatMock.mock.calls.map(([, member]) => member.botId)).toEqual(['b-0', 'b-2'])
    expect(createGroupHome).not.toHaveBeenCalled()
    expect(store.list()).toEqual([])
  })

  it('preserves installation refusal facts with bot identity for proven agent updates', async () => {
    startBotSessionMock.mockReset()
    closeMemberChatMock.mockReset()
    const bots = [testBot('b-0', 'Atlas', 'hermes'), testBot('b-1', 'Notes', 'claude')]
    const { groups } = setup({
      bots: {
        assertEnabled: () => {},
        enabled: () => true,
        list: () => bots,
        createGroupHome: vi.fn()
      }
    })
    const tooOldRefusal = refuse(
      'structured_agent_session_unsupported',
      {
        reason: 'hostUnsupported',
        agentInstallation: {
          agent: 'hermes',
          installedVersion: '0.20.5',
          minimumVersion: '0.23.0'
        }
      },
      'Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.'
    )
    startBotSessionMock.mockImplementation((_runtime, bot: Bot, input: { sessionId?: string }) =>
      bot.id === 'b-0'
        ? Promise.reject(new BotSessionRefusedError(bot.agent, tooOldRefusal, { atRest: true }))
        : Promise.resolve(input.sessionId ?? 's-1')
    )

    let thrown: unknown
    try {
      await createBotGroup(groups, { name: 'Team', botIds: ['b-0', 'b-1'] })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(BotFailureError)
    const failure = thrown as BotFailureError
    expect(failure.data.botFailure.code).toBe('groupBotSessionRefused')
    expect(failure.data.botId).toBe('b-0')
    expect(failure.data.refusal).toEqual({
      code: 'structured_agent_session_unsupported',
      details: {
        reason: 'hostUnsupported',
        agentInstallation: {
          agent: 'hermes',
          installedVersion: '0.20.5',
          minimumVersion: '0.23.0'
        }
      }
    })
    expect(failure.message).toContain('Unable to set up Atlas.')
    expect(failure.message).toContain('0.20.5')
    expect(failure.message).toContain('0.23.0')
  })
})
