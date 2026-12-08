import { describe, expect, it, vi } from 'vitest'
import { relinkBotSkills } from '../../../bots/bot-skill-projects'
import type { Bot } from '../../../../shared/bot-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { replaceAgentSessionRecordOptions } from '../../agent-session/records/agent-session-record-options'
import { updateBot } from './bots-update'

// The skill relink is a post-save effect: it touches the bot home, so the test only observes the call.
vi.mock('../../../bots/bot-skill-projects', () => ({
  relinkBotSkills: vi.fn(async () => undefined)
}))

function makeHarness(initialBot: Bot, initialRecords: readonly AgentSessionRecord[]) {
  let bot = initialBot
  const records = new Map(initialRecords.map((record) => [record.sessionId, record]))
  const replaceSessionOptions = vi.fn(
    async (args: Parameters<typeof replaceAgentSessionRecordOptions>[1]) => {
      const current = records.get(args.sessionId)
      if (!current) {
        throw new Error(`missing_record:${args.sessionId}`)
      }
      const next = replaceAgentSessionRecordOptions(current, args)
      records.set(args.sessionId, next)
      return next
    }
  )
  const listWorkspaceStructuredSessions = vi.fn(async (worktreeId: string) => ({
    sessionIds: [...records.values()]
      .filter((record) => record.location.workspaceId === worktreeId)
      .map((record) => record.sessionId),
    hasUnreadable: false
  }))
  const openAgentSessionRecordStore = vi.fn(async () => ({
    getRecord: (sessionId: string) => records.get(sessionId) ?? null,
    replaceSessionOptions
  }))

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only these runtime members.
  const context = {
    callerScope: { kind: 'desktop' },
    runtime: {
      bots: {
        update: async (
          _id: string,
          edit: (current: Bot) => { launch?: Bot['launch'] | null; name?: string }
        ) => {
          const patch = edit(bot)
          const { launch, ...rest } = patch
          bot = {
            ...bot,
            ...rest,
            ...(launch === null ? { launch: undefined } : launch !== undefined ? { launch } : {})
          }
          return bot
        }
      },
      listWorkspaceStructuredSessions,
      openAgentSessionRecordStore,
      listRepos: () => [],
      listProjects: () => [],
      listVisibleProjectHostSetups: () => []
    }
  } as unknown as Parameters<typeof updateBot>[1]

  return {
    context,
    records,
    listWorkspaceStructuredSessions,
    openAgentSessionRecordStore,
    replaceSessionOptions
  }
}

describe('updateBot launch propagation', () => {
  it('writes new launch options to all matching-provider sessions in the bot home and skips unchanged or cleared launches', async () => {
    const bot = makeTestBot({
      id: 'bot-hb',
      agent: 'antigravity',
      folderWorkspaceId: 'home-hb',
      launch: { model: 'gemini-4-neon' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const homeChatBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: 'home-chat', runtimeFence: 4, claimStatus: 'live' })
    )
    const homeChat: AgentSessionRecord = {
      ...homeChatBase,
      provider: 'antigravity',
      options: { model: 'gemini-4-neon' },
      permissionMode: 'auto',
      location: { ...homeChatBase.location, workspaceId: home, workspaceKind: 'folder' }
    }
    const secondHomeChatBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: 'home-chat-2',
        runtimeFence: 7,
        claimStatus: 'released',
        ownerProcess: null
      })
    )
    const secondHomeChat: AgentSessionRecord = {
      ...secondHomeChatBase,
      provider: 'antigravity',
      options: { model: 'gemini-4-neon' },
      permissionMode: 'ask',
      location: { ...secondHomeChatBase.location, workspaceId: home, workspaceKind: 'folder' }
    }
    const otherWorkspaceBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: 'other-workspace-chat',
        runtimeFence: 5,
        claimStatus: 'released',
        ownerProcess: null
      })
    )
    const otherWorkspaceChat: AgentSessionRecord = {
      ...otherWorkspaceBase,
      provider: 'antigravity',
      options: { model: 'gemini-4-neon' },
      location: {
        ...otherWorkspaceBase.location,
        workspaceId: folderWorkspaceKey('other-workspace'),
        workspaceKind: 'folder'
      }
    }
    const oldProviderBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: 'old-claude-chat',
        runtimeFence: 2,
        claimStatus: 'live'
      })
    )
    const oldProviderChat: AgentSessionRecord = {
      ...oldProviderBase,
      provider: 'claude',
      options: { model: 'claude-sonnet' },
      location: { ...oldProviderBase.location, workspaceId: home, workspaceKind: 'folder' }
    }

    const { context, records, listWorkspaceStructuredSessions, replaceSessionOptions } =
      makeHarness(bot, [homeChat, secondHomeChat, otherWorkspaceChat, oldProviderChat])

    // 1. Changing launch pushes the new seed to matching-provider sessions in the bot home and preserves permissionMode.
    await updateBot(
      {
        botId: bot.id,
        updates: { launch: { model: 'gemini-4-hydrogen', options: { effort: 'high' } } }
      },
      context
    )

    expect(listWorkspaceStructuredSessions).toHaveBeenCalledWith(home)
    expect(replaceSessionOptions).toHaveBeenCalledTimes(2)
    expect(records.get('home-chat')?.options).toEqual({
      model: 'gemini-4-hydrogen',
      effort: 'high'
    })
    expect(records.get('home-chat')?.permissionMode).toBe('auto')
    expect(records.get('home-chat-2')?.options).toEqual({
      model: 'gemini-4-hydrogen',
      effort: 'high'
    })
    expect(records.get('home-chat-2')?.permissionMode).toBe('ask')
    // Sessions in other workspaces and different-provider sessions are untouched.
    expect(records.get('other-workspace-chat')?.options).toEqual({ model: 'gemini-4-neon' })
    expect(records.get('old-claude-chat')?.options).toEqual({ model: 'claude-sonnet' })

    // 2. Same launch again does nothing.
    replaceSessionOptions.mockClear()
    await updateBot(
      {
        botId: bot.id,
        updates: { launch: { model: 'gemini-4-hydrogen', options: { effort: 'high' } } }
      },
      context
    )
    expect(replaceSessionOptions).not.toHaveBeenCalled()

    // 3. Unrelated update without launch does nothing.
    await updateBot({ botId: bot.id, updates: { name: 'hb-renamed' } }, context)
    expect(replaceSessionOptions).not.toHaveBeenCalled()

    // 4. Clearing launch (null) does not push to sessions.
    await updateBot({ botId: bot.id, updates: { launch: null } }, context)
    expect(replaceSessionOptions).not.toHaveBeenCalled()
    expect(records.get('home-chat')?.options).toEqual({
      model: 'gemini-4-hydrogen',
      effort: 'high'
    })
  })

  it('drops launch options the session provider does not accept before writing them', async () => {
    const bot = makeTestBot({
      id: 'bot-mlb',
      agent: 'claude',
      folderWorkspaceId: 'home-mlb',
      launch: { model: 'claude-sonnet' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const chatBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: 'claude-home-chat',
        runtimeFence: 3,
        claimStatus: 'live'
      })
    )
    const claudeChat: AgentSessionRecord = {
      ...chatBase,
      provider: 'claude',
      options: { model: 'claude-sonnet' },
      location: { ...chatBase.location, workspaceId: home, workspaceKind: 'folder' }
    }
    const { context, records, replaceSessionOptions } = makeHarness(bot, [claudeChat])

    // serviceTier is a Codex-only key: writing it into a Claude record refuses every later send.
    await updateBot(
      {
        botId: bot.id,
        updates: { launch: { model: 'claude-opus', options: { serviceTier: 'fast' } } }
      },
      context
    )

    expect(replaceSessionOptions).toHaveBeenCalledTimes(1)
    expect(records.get('claude-home-chat')?.options).toEqual({ model: 'claude-opus' })
  })

  it('keeps post-save effects running when session propagation fails', async () => {
    const bot = makeTestBot({
      id: 'bot-mlb',
      agent: 'claude',
      folderWorkspaceId: 'home-mlb',
      launch: { model: 'claude-sonnet' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const chatBase = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: 'home-chat', runtimeFence: 2, claimStatus: 'live' })
    )
    const homeChat: AgentSessionRecord = {
      ...chatBase,
      provider: 'claude',
      options: { model: 'claude-sonnet' },
      location: { ...chatBase.location, workspaceId: home, workspaceKind: 'folder' }
    }
    const { context, listWorkspaceStructuredSessions, openAgentSessionRecordStore } = makeHarness(
      bot,
      [homeChat]
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 1. Listing the bot home fails: the launch is already saved, so the skill relink must still run.
    listWorkspaceStructuredSessions.mockRejectedValueOnce(new Error('listing failed'))
    await expect(
      updateBot(
        {
          botId: bot.id,
          updates: { launch: { model: 'claude-opus' }, skillProjects: [] }
        },
        context
      )
    ).resolves.toBeDefined()
    expect(relinkBotSkills).toHaveBeenCalledTimes(1)
    expect(openAgentSessionRecordStore).not.toHaveBeenCalled()

    // 2. Opening the record store fails: the second await inside the propagation must not escape either.
    // The seeded home chat keeps the session list nonempty, so the store open is actually reached.
    openAgentSessionRecordStore.mockRejectedValueOnce(new Error('store open failed'))
    await expect(
      updateBot({ botId: bot.id, updates: { launch: { model: 'claude-haiku' } } }, context)
    ).resolves.toBeDefined()
    expect(openAgentSessionRecordStore).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[bots] could not propagate the bot launch change to its sessions',
      expect.objectContaining({ botId: bot.id })
    )

    warn.mockRestore()
  })
})
