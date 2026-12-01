import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  StructuredSessionOpenDeps,
  StructuredSessionOpenResult,
  StructuredSessionOpenSource
} from '../../../shared/agent-session/view/open-structured-agent-session'
import { stampBotHostEntries } from './bot-catalog-host-entry'

type StoreState = {
  activeView: string
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  groupsByWorktree: Record<string, readonly { id: string; activeTabId?: string | null }[]>
  activeGroupIdByWorktree: Record<string, string | undefined>
  unifiedTabsByWorktree: Record<string, readonly { id: string; lastFocusedAt?: number }[]>
  fetchFolderWorkspaces: (args: unknown) => Promise<void>
}
type StoreListener = (state: StoreState, previous: StoreState) => void

const mocks = vi.hoisted(() => {
  const listeners = new Set<StoreListener>()
  const state: StoreState = {
    activeView: 'terminal',
    activeWorktreeId: 'folder:elsewhere',
    activeWorkspaceExecutionHostId: null,
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    fetchFolderWorkspaces: async () => {}
  }
  const tabsByWorktree: Record<string, string[]> = {}
  const focusedTabByWorktree: Record<string, string | null> = {}
  const notices: string[] = []
  const write = (change: () => void): void => {
    const previous = { ...state }
    change()
    listeners.forEach((listener) => listener(state, previous))
  }
  const focusTab = (workspaceId: string, tabId: string): void => {
    const existing = tabsByWorktree[workspaceId] ?? []
    if (!existing.includes(tabId)) {
      tabsByWorktree[workspaceId] = [...existing, tabId]
    }
    focusedTabByWorktree[workspaceId] = tabId
  }
  const activateWorkspace = (
    folderWorkspaceId: string,
    opts?: { executionHostId?: ExecutionHostId; providesInitialSurface?: boolean }
  ): boolean => {
    const workspaceId = `folder:${folderWorkspaceId}`
    const tabs = tabsByWorktree[workspaceId] ?? []
    if (tabs.length === 0 && opts?.providesInitialSurface !== true) {
      tabsByWorktree[workspaceId] = ['initial-terminal']
      focusedTabByWorktree[workspaceId] = 'initial-terminal'
    } else if (!(workspaceId in focusedTabByWorktree)) {
      focusedTabByWorktree[workspaceId] = tabs[0] ?? null
    }
    write(() => {
      state.activeView = 'terminal'
      state.activeWorktreeId = workspaceId
      state.activeWorkspaceExecutionHostId = opts?.executionHostId ?? null
    })
    return true
  }
  return {
    state,
    listeners,
    tabsByWorktree,
    focusedTabByWorktree,
    notices,
    botsByHost: new Map<ExecutionHostId, Bot[]>(),
    hostState: new Map<ExecutionHostId, 'live' | 'unreachable'>(),
    focusTab,
    activateWorkspace,
    fetchFolderWorkspaces: vi.fn(),
    refreshBots: vi.fn(),
    openBotChat: vi.fn(),
    callBotRpc: vi.fn(),
    openDesktopStructuredSession: vi.fn(),
    baseLocate: vi.fn(),
    baseReveal: vi.fn(),
    callStructuredSessionParty: vi.fn()
  }
})

vi.mock('sonner', () => ({
  toast: {
    info: (message: string) => mocks.notices.push(message),
    error: (message: string) => mocks.notices.push(message)
  }
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, vars?: Record<string, string>) =>
    vars
      ? Object.entries(vars).reduce((text, [k, v]) => text.replaceAll(`{{${k}}}`, v), fallback)
      : fallback
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: StoreListener) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: (_state: unknown, hostId: string) => hostId
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/store/workspaces/catalog/workspace-record-fields', () => ({
  selectFolderWorkspaces: () => []
}))
vi.mock('./bot-access-requests', () => ({ reviewAccessRequest: vi.fn() }))
vi.mock('./bot-catalog-snapshot', () => ({
  readBotHostIds: () => [...mocks.botsByHost.keys()],
  readBotHostState: (hostId: ExecutionHostId) => mocks.hostState.get(hostId) ?? 'live',
  readHostBots: (hostId: ExecutionHostId) => mocks.botsByHost.get(hostId) ?? [],
  readLiveBotHostIds: () => [...mocks.botsByHost.keys()],
  readUpdateNeededBotHosts: () => []
}))
vi.mock('./bot-catalog', () => ({
  openBotChat: mocks.openBotChat,
  openBotHome: (bot: Bot) =>
    mocks.activateWorkspace(bot.folderWorkspaceId, { executionHostId: bot.hostId }),
  openBotHomeTab: vi.fn(),
  refreshBots: mocks.refreshBots
}))
vi.mock('./bot-hosts', () => ({
  botHostTarget: (hostId: ExecutionHostId) =>
    hostId === LOCAL_EXECUTION_HOST_ID
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: hostId.replace('runtime:', '') },
  botTarget: (bot: { hostId: ExecutionHostId }) =>
    bot.hostId === LOCAL_EXECUTION_HOST_ID
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: bot.hostId.replace('runtime:', '') },
  callBotRpc: mocks.callBotRpc
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: (target: { kind: string; environmentId?: string }) =>
    target.kind === 'environment' ? target.environmentId : null
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRegistration: () => 'reg-1'
}))
vi.mock('@/store/slices/runtime-status/runtime-status-connection-generation', () => ({
  getRuntimeEnvironmentConnectionGeneration: () => 1
}))
vi.mock('./workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: (
    folderWorkspaceId: string,
    opts?: { executionHostId?: ExecutionHostId; providesInitialSurface?: boolean }
  ) => {
    mocks.activateWorkspace(folderWorkspaceId, opts)
    return { opened: { primaryTabId: null } }
  }
}))
vi.mock('./agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: (args: { worktreeId: string; sessionId: string }) => {
    const tabId = `agent-session:${args.sessionId}`
    if (!(mocks.tabsByWorktree[args.worktreeId] ?? []).includes(tabId)) {
      return false
    }
    mocks.focusTab(args.worktreeId, tabId)
    return true
  },
  activateStructuredAgentSessionTabOnOwner: (worktreeId: string, sessionId: string) => {
    mocks.focusTab(worktreeId, `agent-session:${sessionId}`)
  }
}))
vi.mock('./agent-session/open/structured-session-restore', () => ({
  callStructuredSessionParty: mocks.callStructuredSessionParty,
  withStructuredSessionRestoreTimeout: <T>(promise: Promise<T>) => promise
}))
vi.mock('./agent-session/open/activate-ai-vault-structured-session', () => ({
  openDesktopStructuredSession: mocks.openDesktopStructuredSession
}))
vi.mock('./agent-session/open/open-existing-structured-session', () => ({
  pairedBotThreadOpenDeps: () => ({
    activate: vi.fn(() => true),
    tabs: vi.fn(() => []),
    refresh: vi.fn(async () => {}),
    locate: mocks.baseLocate,
    reveal: mocks.baseReveal
  })
}))
vi.mock('./agent-session/open/chat-open-failure-toast', () => ({
  showChatOpenUnavailable: vi.fn()
}))

import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { openBotLinkSession } from './bot-session-link-open'

function makeBot(id: string, folderWorkspaceId: string): Bot {
  return {
    id,
    name: `Bot ${id}`,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: folderWorkspaceId,
    folderWorkspaceId,
    agent: 'claude',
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

const localBotA = makeBot('bot-a', 'home-a')
const localBotB = makeBot('bot-b', 'home-b')
const [remoteBot] = stampBotHostEntries('runtime:env-1', [makeBot('bot-remote', 'home-remote')])

function reset(): void {
  cancelPendingBotThreadOpen()
  mocks.listeners.clear()
  mocks.notices.length = 0
  for (const map of [mocks.tabsByWorktree, mocks.focusedTabByWorktree]) {
    for (const key of Object.keys(map)) {
      delete map[key]
    }
  }
  mocks.botsByHost.clear()
  mocks.hostState.clear()
  mocks.botsByHost.set(LOCAL_EXECUTION_HOST_ID, [localBotA, localBotB])
  mocks.botsByHost.set('runtime:env-1', [remoteBot])
  mocks.hostState.set(LOCAL_EXECUTION_HOST_ID, 'live')
  mocks.hostState.set('runtime:env-1', 'live')
  mocks.state.activeView = 'terminal'
  mocks.state.activeWorktreeId = 'folder:elsewhere'
  mocks.state.activeWorkspaceExecutionHostId = null
  mocks.state.groupsByWorktree = {}
  mocks.state.activeGroupIdByWorktree = {}
  mocks.state.unifiedTabsByWorktree = {}
  mocks.state.fetchFolderWorkspaces = mocks.fetchFolderWorkspaces

  for (const fn of [
    mocks.fetchFolderWorkspaces,
    mocks.refreshBots,
    mocks.openBotChat,
    mocks.callBotRpc,
    mocks.openDesktopStructuredSession,
    mocks.baseLocate,
    mocks.baseReveal,
    mocks.callStructuredSessionParty
  ]) {
    fn.mockReset()
  }
  mocks.fetchFolderWorkspaces.mockResolvedValue(undefined)
  mocks.refreshBots.mockResolvedValue(undefined)
  mocks.openBotChat.mockImplementation(async (bot: { id: string }) => `session-home-${bot.id}`)
  mocks.callBotRpc.mockResolvedValue({ ok: true })
  mocks.openDesktopStructuredSession.mockImplementation(
    async (
      source: Extract<StructuredSessionOpenSource, { kind: 'history' }>,
      options: { deps?: Partial<StructuredSessionOpenDeps> }
    ): Promise<StructuredSessionOpenResult> => {
      void options
      const { workspaceId, sessionId } = source.structuredSession
      mocks.focusTab(workspaceId, `agent-session:${sessionId}`)
      return {
        kind: 'opened',
        target: { sessionId, worktreeId: workspaceId },
        tab: { id: `agent-session:${sessionId}`, sessionId }
      }
    }
  )
}

describe('openBotLinkSession', () => {
  beforeEach(reset)

  it('opens and focuses an owned native bot chat on the local host', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })

    await openBotLinkSession('bot-a', 'session-bot-a-1')

    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.state.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-bot-a-1')
    expect(mocks.notices).toEqual([])
  })

  it('resolves a paired remote bot and follows /clear lineage to the live successor session', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-live-2', worktreeId: 'folder:home-remote' }
    })

    await openBotLinkSession('bot-remote', 'session-root-1')

    expect(mocks.state.activeWorktreeId).toBe('folder:home-remote')
    expect(mocks.state.activeWorkspaceExecutionHostId).toBe('runtime:env-1')
    expect(mocks.focusedTabByWorktree['folder:home-remote']).toBe('agent-session:session-live-2')
    expect(mocks.notices).toEqual([])
  })

  it('refuses sessions owned by another bot or a git worktree and opens bot Home instead', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-b-1', worktreeId: 'folder:home-b' }
    })
    await openBotLinkSession('bot-a', 'session-bot-b-1')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.tabsByWorktree['folder:home-b']).toBeUndefined()
    expect(mocks.notices).toEqual(["Couldn't find that chat for this bot. Opened Home instead."])

    reset()
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-wt-1', worktreeId: 'worktree-1' }
    })
    await openBotLinkSession('bot-a', 'session-wt-1')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.tabsByWorktree['worktree-1']).toBeUndefined()
    expect(mocks.notices).toEqual(["Couldn't find that chat for this bot. Opened Home instead."])
  })

  it('falls back to bot Home for missing sessions and short non-Orca ids without host RPC', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({ location: null, lost: 'chat' })
    await openBotLinkSession('bot-a', 'session-missing-1')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.notices).toEqual(["Couldn't find that chat for this bot. Opened Home instead."])

    reset()
    mocks.callStructuredSessionParty.mockRejectedValueOnce(new Error('unexpected host lookup'))
    await openBotLinkSession('bot-a', 'short')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.notices).toEqual(["Couldn't find that chat for this bot. Opened Home instead."])
  })

  it('never leaves Bot Home blank when reveal fails, throws, or the host disconnects', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })
    mocks.openDesktopStructuredSession.mockResolvedValueOnce({
      kind: 'failed',
      failure: { reason: 'unreachable', beforeEffects: false }
    })
    await openBotLinkSession('bot-a', 'session-bot-a-1')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.tabsByWorktree['folder:home-a']).toContain('agent-session:session-home-bot-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.notices).toEqual(["Couldn't open that chat. Opened Home instead."])

    reset()
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-remote-1', worktreeId: 'folder:home-remote' }
    })
    mocks.openDesktopStructuredSession.mockResolvedValueOnce({
      kind: 'failed',
      failure: { reason: 'unreachable', beforeEffects: false }
    })
    mocks.openBotChat.mockRejectedValueOnce(new Error('host disconnected'))
    mocks.fetchFolderWorkspaces
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('offline'))
    await openBotLinkSession('bot-remote', 'session-remote-1')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-remote')
    expect(mocks.tabsByWorktree['folder:home-remote']).toEqual(['initial-terminal'])
    expect(mocks.focusedTabByWorktree['folder:home-remote']).toBe('initial-terminal')
    expect(mocks.notices).toEqual(["Couldn't open that chat. Opened Home instead."])

    reset()
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })
    mocks.openDesktopStructuredSession.mockRejectedValueOnce(new Error('boom'))
    await openBotLinkSession('bot-a', 'session-bot-a-1')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
    expect(mocks.notices).toEqual(["Couldn't open that chat. Opened Home instead."])
  })

  it('prevents a stale Link 1 fallback from stealing focus or showing a notice after Link 2 wins', async () => {
    const startSlowFallback = () => {
      let resolveHome: ((sessionId: string) => void) | undefined
      mocks.openBotChat.mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveHome = resolve
          })
      )
      mocks.callStructuredSessionParty.mockResolvedValueOnce({ location: null, lost: 'chat' })
      return {
        link: openBotLinkSession('bot-a', 'session-missing-1'),
        resolve: async () => {
          await vi.waitFor(() => expect(resolveHome).toBeTypeOf('function'))
          if (!resolveHome) {
            throw new Error('openBotChat did not start')
          }
          return resolveHome
        }
      }
    }

    const first = startSlowFallback()
    const finishLink1 = await first.resolve()
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-2', worktreeId: 'folder:home-a' }
    })
    await openBotLinkSession('bot-a', 'session-bot-a-2')
    finishLink1('session-home-bot-a')
    await first.link
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-bot-a-2')
    expect(mocks.notices).toEqual([])

    reset()
    const crossBot = startSlowFallback()
    const finishCross = await crossBot.resolve()
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-b-1', worktreeId: 'folder:home-b' }
    })
    await openBotLinkSession('bot-b', 'session-bot-b-1')
    finishCross('session-home-bot-a')
    await crossBot.link
    expect(mocks.state.activeWorktreeId).toBe('folder:home-b')
    expect(mocks.focusedTabByWorktree['folder:home-b']).toBe('agent-session:session-bot-b-1')
    expect(mocks.tabsByWorktree['folder:home-a']).toBeUndefined()
    expect(mocks.notices).toEqual([])
  })

  it('guards locate and reveal deps against returning another workspace', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })
    mocks.baseLocate.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-b-1', worktreeId: 'folder:home-b' }
    })
    mocks.baseReveal.mockResolvedValueOnce({
      sessionId: 'session-bot-b-1',
      worktreeId: 'folder:home-b',
      agent: 'claude'
    })
    let locateResult: unknown
    let revealResult: unknown
    mocks.openDesktopStructuredSession.mockImplementationOnce(
      async (
        _source: unknown,
        options: {
          deps: {
            locate: (address: string, messageIds: readonly string[]) => Promise<unknown>
            reveal: (target: { worktreeId: string; sessionId: string }) => Promise<unknown>
          }
        }
      ) => {
        locateResult = await options.deps.locate('orca_session_id:session-bot-a-1', [])
        revealResult = await options.deps.reveal({
          worktreeId: 'folder:home-a',
          sessionId: 'session-bot-a-1'
        })
        return { kind: 'failed', failure: { reason: 'gone', beforeEffects: true } }
      }
    )

    await openBotLinkSession('bot-a', 'session-bot-a-1')

    expect(locateResult).toEqual({ location: null, lost: 'chat' })
    expect(revealResult).toBe('gone')
    expect(mocks.state.activeWorktreeId).toBe('folder:home-a')
    expect(mocks.focusedTabByWorktree['folder:home-a']).toBe('agent-session:session-home-bot-a')
  })

  it('reports host unreachable without switching workspaces when ownership verification disconnects', async () => {
    mocks.callStructuredSessionParty.mockRejectedValueOnce(new Error('ETIMEDOUT'))

    await openBotLinkSession('bot-remote', 'session-remote-1')

    expect(mocks.state.activeWorktreeId).toBe('folder:elsewhere')
    expect(mocks.tabsByWorktree['folder:home-remote']).toBeUndefined()
    expect(mocks.notices).toEqual([
      "Couldn't reach runtime:env-1. The bot may be there; open the link again once it's back."
    ])
  })
})
