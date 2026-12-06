import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Bot } from '../../shared/bot-types'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotItem } from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { BOT_DELETE_HANDLERS } from './bot-delete'
import { deletePreviewToken, resolveBotSelector } from './bot-delete-preview'

const RUNTIME_ID = 'runtime-1'

function bot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Retired Bot',
    hostId: 'local',
    folder: 'retired-bot',
    folderWorkspaceId: 'folder-1',
    agent: 'opencode',
    avatar: null,
    paused: false,
    members: [],
    notifications: {},
    slack: null,
    linear: null,
    github: null,
    ...overrides
  } as Bot
}

function chat(overrides: Partial<BotChatRow> = {}): BotChatRow {
  return {
    id: 'chat-1',
    title: 'Home',
    lastActivityAt: 1,
    lastAsked: null,
    lastSaid: null,
    home: true,
    closed: false,
    ...overrides
  } as BotChatRow
}

function worktree(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  return {
    worktreeId: 'repo-1::/w/one',
    repoId: 'repo-1',
    repo: 'repo',
    path: '/w/one',
    branch: 'refs/heads/work',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'one',
    workspaceStatus: 'in-progress',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'ready',
    agents: [],
    ...overrides
  } as RuntimeWorktreePsSummary
}

function worker(overrides: Partial<BotWorkerSummary> = {}): BotWorkerSummary {
  return {
    id: 'work-1',
    title: 'Rotate retired bots',
    agent: 'opencode',
    state: 'working',
    dispatchId: 'ctx-1',
    workspace: '/w/one',
    server: null,
    pr: null,
    startedAt: 1,
    source: { source: 'app', title: null },
    ...overrides
  } as BotWorkerSummary
}

function item(overrides: Partial<BotItem> = {}): BotItem {
  return {
    number: 22,
    title: 'Panel Club offline scoring research',
    status: 'in_progress',
    ...overrides
  } as BotItem
}

type FakeState = {
  bots: Bot[]
  chats: BotChatRow[]
  rows: RuntimeWorktreePsSummary[]
  workers: BotWorkerSummary[]
  items: BotItem[]
  failChats: boolean
  failCallerLookup: boolean
  failWork: boolean
  failItems: boolean
  truncated: boolean
  omittedHosts: string[]
  calls: { method: string; params: unknown }[]
}

function fakeClient(state: FakeState) {
  return {
    call: async (method: string, params?: unknown) => {
      state.calls.push({ method, params })
      if (method === 'bots.list') {
        return {
          id: 'list',
          ok: true,
          result: { bots: state.bots, threadReplies: false },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'bots.deleteOffer') {
        const offer = params as { botId: string; deleteHome?: boolean }
        return {
          id: 'offer',
          ok: true,
          result: {
            offered: true,
            offerId: 'offer-1',
            fingerprint: 'fp-1',
            message: `Your owner now sees a delete card for ${state.bots.find((entry) => entry.id === offer.botId)?.name ?? 'the bot'}. Nothing is deleted until they press Delete bot.`
          },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'bots.chats') {
        const withBot = params as { botId?: string }
        if (withBot.botId ? state.failChats : state.failCallerLookup) {
          throw new Error('chats unavailable')
        }
        return {
          id: 'chats',
          ok: true,
          result: {
            bot: withBot.botId ? (state.bots[0]?.name ?? '') : (state.bots[0]?.name ?? ''),
            chats: withBot.botId ? state.chats : []
          },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'bots.work.list') {
        if (state.failWork) {
          throw new Error('work unavailable')
        }
        return {
          id: 'work',
          ok: true,
          result: { botName: state.bots[0]?.name ?? '', items: state.workers },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'bots.items.list') {
        if (state.failItems) {
          throw new Error('items unavailable')
        }
        return {
          id: 'items',
          ok: true,
          result: {
            botId: state.bots[0]?.id ?? '',
            botName: state.bots[0]?.name ?? '',
            items: state.items
          },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'worktree.ps') {
        return {
          id: 'ps',
          ok: true,
          result: {
            worktrees: state.rows,
            totalCount: state.rows.length,
            truncated: state.truncated,
            hostScope: { hostIds: ['local'], omittedHostIds: state.omittedHosts }
          },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      if (method === 'bots.delete') {
        state.bots = state.bots.filter((entry) => entry.id !== (params as { botId: string }).botId)
        return {
          id: 'delete',
          ok: true,
          result: { deleted: true },
          _meta: { runtimeId: RUNTIME_ID }
        }
      }
      throw new Error(`unexpected ${method}`)
    }
  } as never
}

async function run(
  flags: [string, string | boolean][],
  state: FakeState
): Promise<{ logs: string[]; error: unknown }> {
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
  })
  const error = await BOT_DELETE_HANDLERS['bot delete']({
    flags: new Map(flags),
    client: fakeClient(state),
    cwd: '/',
    json: true,
    rawArgs: []
  }).then(
    () => null,
    (failure: unknown) => failure
  )
  return { logs, error }
}

function state(): FakeState {
  return {
    bots: [
      bot(),
      bot({ id: 'bot-2', name: 'Other Bot', folder: 'other-bot', folderWorkspaceId: 'folder-2' })
    ],
    chats: [chat(), chat({ id: 'chat-2', title: 'Old', closed: true })],
    rows: [
      worktree({ worktreeId: 'folder-1::home', displayName: 'retired-bot', botHome: true }),
      worktree({
        worktreeId: 'repo-1::/w/one',
        displayName: 'one',
        path: '/w/one',
        branch: 'refs/heads/work/one',
        bot: 'Retired Bot',
        agents: [
          {
            paneKey: 'pane-1',
            parentPaneKey: null,
            state: 'working',
            agentType: 'claude',
            prompt: '',
            taskTitle: null,
            displayName: null,
            lastAssistantMessage: null,
            toolName: null,
            toolInput: null,
            interrupted: false,
            stateStartedAt: 1,
            updatedAt: 1
          }
        ],
        liveTerminalCount: 1
      }),
      worktree({
        worktreeId: 'repo-1::/w/two',
        displayName: 'two',
        path: '/w/two',
        branch: 'refs/heads/work/two',
        bot: 'Retired Bot'
      })
    ],
    workers: [worker()],
    items: [item()],
    failChats: false,
    failCallerLookup: false,
    failWork: false,
    failItems: false,
    truncated: false,
    omittedHosts: [],
    calls: []
  }
}

function token(log: string | undefined): string {
  return JSON.parse(log ?? '{}').result.previewToken as string
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('resolveBotSelector', () => {
  const bots = [bot(), bot({ id: 'bot-2', name: 'Other Bot' })]

  it('matches a stable id, an explicit name, or a bare name', () => {
    expect(resolveBotSelector(bots, 'id:bot-2').name).toBe('Other Bot')
    expect(resolveBotSelector(bots, 'name:other bot').name).toBe('Other Bot')
    expect(resolveBotSelector(bots, 'retired bot').name).toBe('Retired Bot')
  })

  it('prefers an id over a name', () => {
    expect(resolveBotSelector([bot({ id: 'bot-1', name: 'bot-2' })], 'bot-1').name).toBe('bot-2')
  })

  it('refuses an unknown bot and an ambiguous name', () => {
    expect(() => resolveBotSelector(bots, 'missing')).toThrow(
      expect.objectContaining({ code: 'bot_not_found' })
    )
    expect(() => resolveBotSelector([bot(), bot({ id: 'bot-3' })], 'Retired Bot')).toThrow(
      expect.objectContaining({ code: 'ambiguous_bot' })
    )
  })
})

describe('deletePreviewToken', () => {
  const base = {
    bot: bot(),
    deleteHome: false,
    worktrees: [
      { id: 'w-1', branch: 'one' },
      { id: 'w-2', branch: 'two' }
    ],
    openChatIds: ['chat-1', 'chat-2'],
    workerIds: ['work-1'],
    itemKeys: ['22:in_progress'],
    coverage: {
      chats: true,
      worktrees: true,
      workers: true,
      items: true,
      worktreesComplete: true,
      truncated: false,
      omittedHosts: [] as string[]
    }
  }

  it('is stable regardless of array order', () => {
    expect(deletePreviewToken(base)).toBe(
      deletePreviewToken({
        ...base,
        worktrees: base.worktrees.toReversed(),
        openChatIds: base.openChatIds.toReversed(),
        workerIds: [...base.workerIds].toReversed(),
        itemKeys: [...base.itemKeys].toReversed()
      })
    )
  })

  it('changes when the bot, a worktree, an open chat or the home choice changes', () => {
    const original = deletePreviewToken(base)
    expect(deletePreviewToken({ ...base, deleteHome: true })).not.toBe(original)
    expect(deletePreviewToken({ ...base, worktrees: [{ id: 'w-1', branch: 'one' }] })).not.toBe(
      original
    )
    expect(deletePreviewToken({ ...base, openChatIds: ['chat-1'] })).not.toBe(original)
    expect(deletePreviewToken({ ...base, workerIds: ['work-2'] })).not.toBe(original)
    expect(deletePreviewToken({ ...base, itemKeys: ['22:done'] })).not.toBe(original)
    expect(deletePreviewToken({ ...base, bot: bot({ name: 'Renamed Bot' }) })).not.toBe(original)
    expect(deletePreviewToken({ ...base, bot: bot({ avatarRevision: 1 }) })).not.toBe(original)
    expect(deletePreviewToken({ ...base, coverage: { ...base.coverage, chats: false } })).not.toBe(
      original
    )
  })
})

describe('orca bot delete', () => {
  it('previews without deleting and lists impact, active work and preserved worktrees', async () => {
    const current = state()
    const { logs, error } = await run([['bot', 'Retired Bot']], current)
    expect(error).toBeNull()
    expect(current.calls.some((call) => call.method === 'bots.delete')).toBe(false)
    const preview = JSON.parse(logs[0] ?? '{}').result
    expect(preview).toMatchObject({
      status: 'preview',
      bot: { id: 'bot-1', name: 'Retired Bot' },
      preserves: { homeFolder: true, worktrees: true }
    })
    expect(preview.coverage).toEqual({
      chats: true,
      worktrees: true,
      workers: true,
      items: true,
      worktreesComplete: true,
      truncated: false,
      omittedHosts: []
    })
    expect(preview.confirmation.command).toContain('--offer')
    expect(preview.impact.worktrees).toHaveLength(2)
    expect(preview.impact.activeWork).toHaveLength(1)
    expect(preview.impact.activeWork[0]).toMatchObject({
      name: 'one',
      agent: 'working (claude)',
      terminals: 1
    })
    expect(preview.impact.workers).toEqual([
      { id: 'work-1', title: 'Rotate retired bots', state: 'working', workspace: '/w/one' }
    ])
    expect(preview.impact.items).toEqual([
      { number: 22, title: 'Panel Club offline scoring research', status: 'in_progress' }
    ])
    expect(preview.impact.chats).toEqual({ open: 1, closed: 1, openIds: ['chat-1'] })
  })

  it('--offer asks the host for an owner approval card and never calls delete', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
    const current = state()
    const { logs, error } = await run(
      [
        ['bot', 'Other Bot'],
        ['offer', true]
      ],
      current
    )
    expect(error).toBeNull()
    expect(current.calls.find((call) => call.method === 'bots.deleteOffer')?.params).toEqual({
      callerSessionId: 'session-1',
      botId: 'bot-2'
    })
    expect(current.calls.some((call) => call.method === 'bots.delete')).toBe(false)
    expect(JSON.parse(logs[0] ?? '{}').result).toMatchObject({
      offered: true,
      offerId: 'offer-1',
      fingerprint: 'fp-1'
    })
  })

  it('--offer carries --nuke-files as the home-folder choice', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
    const current = state()
    const { error } = await run(
      [
        ['bot', 'Other Bot'],
        ['offer', true],
        ['nuke-files', true]
      ],
      current
    )
    expect(error).toBeNull()
    expect(current.calls.find((call) => call.method === 'bots.deleteOffer')?.params).toEqual({
      callerSessionId: 'session-1',
      botId: 'bot-2',
      deleteHome: true
    })
  })

  it('refuses a token confirmation because only the owner card can delete', async () => {
    const current = state()
    const first = await run([['bot', 'Retired Bot']], current)
    const confirmation = token(first.logs[0])
    const second = await run(
      [
        ['bot', 'Retired Bot'],
        ['confirm', confirmation],
        ['confirm-name', 'Retired Bot']
      ],
      current
    )
    expect(second.error).toMatchObject({ code: 'invalid_argument' })
    expect(current.calls.some((call) => call.method === 'bots.delete')).toBe(false)
  })

  it('refuses to let a bot delete or offer its own deletion', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
    const current = state()
    const first = await run([['bot', 'Retired Bot']], current)
    expect(first.error).toMatchObject({ code: 'invalid_argument' })
    const second = await run(
      [
        ['bot', 'Retired Bot'],
        ['offer', true]
      ],
      current
    )
    expect(second.error).toMatchObject({ code: 'invalid_argument' })
    expect(current.calls.some((call) => call.method === 'bots.deleteOffer')).toBe(false)
  })

  it('refuses when the caller bot identity cannot be read', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
    const current = state()
    current.failCallerLookup = true
    const { error } = await run(
      [
        ['bot', 'Other Bot'],
        ['offer', true]
      ],
      current
    )
    expect(error).toMatchObject({ code: 'caller_unknown' })
    expect(current.calls.some((call) => call.method === 'bots.deleteOffer')).toBe(false)
  })

  it('reports an unknown bot by id or name', async () => {
    const current = state()
    const { error } = await run([['bot', 'name:No Such Bot']], current)
    expect(error).toMatchObject({ code: 'bot_not_found' })
  })
})
