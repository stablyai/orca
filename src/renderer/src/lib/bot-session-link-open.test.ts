import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  StructuredSessionOpenDeps,
  StructuredSessionOpenSource
} from '../../../shared/agent-session/view/open-structured-agent-session'
import { stampBotHostEntries } from './bot-catalog-host-entry'

type StoreState = {
  activeView: string
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  fetchFolderWorkspaces: (args: unknown) => Promise<void>
}
type StoreListener = (state: StoreState, previous: StoreState) => void

const mocks = vi.hoisted(() => {
  const listeners = new Set<StoreListener>()
  const state: StoreState = {
    activeView: 'terminal',
    activeWorktreeId: 'folder:elsewhere',
    activeWorkspaceExecutionHostId: null,
    fetchFolderWorkspaces: async () => {}
  }
  const write = (change: () => void): void => {
    const previous = { ...state }
    change()
    listeners.forEach((listener) => listener(state, previous))
  }
  return {
    state,
    listeners,
    botsByHost: new Map<ExecutionHostId, Bot[]>(),
    hostState: new Map<ExecutionHostId, 'live' | 'unreachable'>(),
    toastInfo: vi.fn(),
    toastError: vi.fn(),
    fetchFolderWorkspaces: vi.fn(),
    refreshBots: vi.fn(),
    openBotHomeTab: vi.fn(),
    callBotRpc: vi.fn(),
    callRuntimeRpc: vi.fn(),
    activateFolder: vi.fn(),
    openDesktopStructuredSession: vi.fn(),
    baseLocate: vi.fn(),
    baseReveal: vi.fn(),
    callStructuredSessionParty: vi.fn(),
    showChatOpenUnavailable: vi.fn(),
    activateStructuredAgentSessionById: vi.fn(),
    setWorkspace: (workspaceId: string, hostId: ExecutionHostId | null): void =>
      write(() => {
        state.activeView = 'terminal'
        state.activeWorktreeId = workspaceId
        state.activeWorkspaceExecutionHostId = hostId
      })
  }
})

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, error: mocks.toastError }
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
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/store/workspaces/catalog/workspace-record-fields', () => ({
  selectFolderWorkspaces: () => []
}))
vi.mock('./bot-access-requests', () => ({
  reviewAccessRequest: vi.fn()
}))
vi.mock('./bot-catalog-snapshot', () => ({
  readBotHostIds: () => [...mocks.botsByHost.keys()],
  readBotHostState: (hostId: ExecutionHostId) => mocks.hostState.get(hostId) ?? 'live',
  readHostBots: (hostId: ExecutionHostId) => mocks.botsByHost.get(hostId) ?? [],
  readLiveBotHostIds: () => [...mocks.botsByHost.keys()],
  readUpdateNeededBotHosts: () => []
}))
vi.mock('./bot-catalog', () => ({
  openBotHome: vi.fn(() => true),
  openBotHomeTab: mocks.openBotHomeTab,
  refreshBots: mocks.refreshBots
}))
vi.mock('./bot-hosts', () => ({
  botHostTarget: (hostId: ExecutionHostId) =>
    hostId === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: hostId.replace('runtime:', '') },
  botTarget: (bot: { hostId: ExecutionHostId }) =>
    bot.hostId === 'local'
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
    opts?: { executionHostId?: ExecutionHostId }
  ) => {
    const result = mocks.activateFolder(folderWorkspaceId, opts)
    if (result && typeof result === 'object' && 'opened' in result) {
      mocks.setWorkspace(`folder:${folderWorkspaceId}`, opts?.executionHostId ?? null)
    }
    return result
  }
}))
vi.mock('./agent-session/open/structured-session-restore', () => ({
  callStructuredSessionParty: mocks.callStructuredSessionParty,
  withStructuredSessionRestoreTimeout: <T>(promise: Promise<T>) => promise
}))
vi.mock('./agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn(),
  openDesktopStructuredSession: mocks.openDesktopStructuredSession,
  structuredSessionOpenFeedback: {
    unavailable: vi.fn(),
    gone: vi.fn(),
    hostCannotOpen: vi.fn()
  }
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
vi.mock('./agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: mocks.activateStructuredAgentSessionById
}))
vi.mock('./agent-session/open/chat-open-failure-toast', () => ({
  showChatOpenUnavailable: mocks.showChatOpenUnavailable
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
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.botsByHost.clear()
  mocks.hostState.clear()
  mocks.botsByHost.set('local', [localBotA, localBotB])
  mocks.botsByHost.set('runtime:env-1', [remoteBot])
  mocks.hostState.set('local', 'live')
  mocks.hostState.set('runtime:env-1', 'live')
  mocks.state.activeView = 'terminal'
  mocks.state.activeWorktreeId = 'folder:elsewhere'
  mocks.state.activeWorkspaceExecutionHostId = null
  mocks.state.fetchFolderWorkspaces = mocks.fetchFolderWorkspaces
  mocks.fetchFolderWorkspaces.mockResolvedValue(undefined)
  mocks.refreshBots.mockResolvedValue(undefined)
  mocks.openBotHomeTab.mockResolvedValue(true)
  mocks.callBotRpc.mockResolvedValue({ ok: true })
  mocks.activateFolder.mockReturnValue({ opened: { primaryTabId: null } })
  mocks.openDesktopStructuredSession.mockImplementation(
    async (
      source: Extract<StructuredSessionOpenSource, { kind: 'history' }>,
      options: { deps?: Partial<StructuredSessionOpenDeps> }
    ) => {
      void options
      return {
        kind: 'opened',
        target: {
          sessionId: source.structuredSession.sessionId,
          worktreeId: source.structuredSession.workspaceId
        },
        tab: { id: 'tab-1', sessionId: source.structuredSession.sessionId }
      }
    }
  )
}

describe('openBotLinkSession', () => {
  beforeEach(reset)

  it('verifies ownership, switches to the bot workspace, opens the native session, and marks it seen on local host', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })

    await openBotLinkSession('bot-a', 'session-bot-a-1')

    expect(mocks.callStructuredSessionParty).toHaveBeenCalledWith(
      { kind: 'local' },
      'orchestration.partyLocation',
      'orca_session_id:session-bot-a-1',
      [],
      expect.any(Object)
    )
    expect(mocks.activateFolder).toHaveBeenCalledWith('home-a', {
      executionHostId: 'local',
      revealInSidebar: false,
      providesInitialSurface: true
    })
    expect(mocks.openDesktopStructuredSession).toHaveBeenCalledWith(
      {
        kind: 'history',
        structuredSession: { workspaceId: 'folder:home-a', sessionId: 'session-bot-a-1' }
      },
      expect.objectContaining({ target: { kind: 'local' } })
    )
    expect(mocks.callBotRpc).toHaveBeenCalledWith(localBotA, 'bots.chats.seen', {
      sessionIds: ['session-bot-a-1']
    })
    expect(mocks.openBotHomeTab).not.toHaveBeenCalled()
    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('resolves paired remote bots and follows /clear lineage to the live successor session', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-live-2', worktreeId: 'folder:home-remote' }
    })

    await openBotLinkSession('bot-remote', 'session-root-1')

    expect(mocks.callStructuredSessionParty).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'orchestration.partyLocation',
      'orca_session_id:session-root-1',
      [],
      expect.any(Object)
    )
    expect(mocks.fetchFolderWorkspaces).toHaveBeenCalledWith({ runtimeEnvironmentId: 'env-1' })
    expect(mocks.activateFolder).toHaveBeenCalledWith('home-remote', {
      executionHostId: 'runtime:env-1',
      revealInSidebar: false,
      providesInitialSurface: true
    })
    expect(mocks.openDesktopStructuredSession).toHaveBeenCalledWith(
      {
        kind: 'history',
        structuredSession: { workspaceId: 'folder:home-remote', sessionId: 'session-live-2' }
      },
      expect.objectContaining({ target: { kind: 'environment', environmentId: 'env-1' } })
    )
    expect(mocks.callBotRpc).toHaveBeenCalledWith(remoteBot, 'bots.chats.seen', {
      sessionIds: ['session-root-1', 'session-live-2']
    })
    expect(mocks.openBotHomeTab).not.toHaveBeenCalled()
  })

  it('refuses a session belonging to another bot and falls back to Home with a brief notice', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-b-1', worktreeId: 'folder:home-b' }
    })

    await openBotLinkSession('bot-a', 'session-bot-b-1')

    expect(mocks.activateFolder).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSession).not.toHaveBeenCalled()
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't find that chat for this bot. Opened Home instead."
    )
  })

  it('refuses a session belonging to a non-bot git worktree and falls back to Home', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-wt-1', worktreeId: 'worktree-1' }
    })

    await openBotLinkSession('bot-a', 'session-wt-1')

    expect(mocks.activateFolder).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSession).not.toHaveBeenCalled()
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't find that chat for this bot. Opened Home instead."
    )
  })

  it('falls back to Home with a brief notice when the session is missing or deleted', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({ location: null, lost: 'chat' })

    await openBotLinkSession('bot-a', 'session-missing-1')

    expect(mocks.activateFolder).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSession).not.toHaveBeenCalled()
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't find that chat for this bot. Opened Home instead."
    )
  })

  it('skips RPC and falls back to Home for a short non-Orca sessionId', async () => {
    await openBotLinkSession('bot-a', 'short')

    expect(mocks.callStructuredSessionParty).not.toHaveBeenCalled()
    expect(mocks.openDesktopStructuredSession).not.toHaveBeenCalled()
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't find that chat for this bot. Opened Home instead."
    )
  })

  it('falls back to Home when the session disappears between ownership check and reveal', async () => {
    mocks.callStructuredSessionParty.mockResolvedValueOnce({
      location: { kind: 'chat', sessionId: 'session-bot-a-1', worktreeId: 'folder:home-a' }
    })
    mocks.openDesktopStructuredSession.mockResolvedValueOnce({
      kind: 'failed',
      failure: { reason: 'gone', beforeEffects: true }
    })

    await openBotLinkSession('bot-a', 'session-bot-a-1')

    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't find that chat for this bot. Opened Home instead."
    )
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
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith(localBotA)
  })

  it('reports host unreachable without falling back to Home when the paired host drops during verification', async () => {
    mocks.callStructuredSessionParty.mockRejectedValueOnce(new Error('ETIMEDOUT'))

    await openBotLinkSession('bot-remote', 'session-remote-1')

    expect(mocks.openBotHomeTab).not.toHaveBeenCalled()
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Couldn't reach runtime:env-1. The bot may be there; open the link again once it's back."
    )
  })
})
