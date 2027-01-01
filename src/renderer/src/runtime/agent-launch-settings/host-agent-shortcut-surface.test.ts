import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AppState } from '@/store/types'
import { launchAgentTabShortcut } from '@/components/terminal/keyboard-shortcuts/agent-tab-shortcut-launch'
import { readNewAgentTabDefault } from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { resolveDefaultAgentForWorktreeNewTab } from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import type { AgentLaunchPreferences } from './host-agent-launch-preferences-resource'
import { resolveShortcutSurfaceLaunch } from '@/components/terminal/keyboard-shortcuts/agent-tab-shortcut-surface'

const fixture = vi.hoisted(
  (): {
    state: AppState | null
    preferences: AgentLaunchPreferences
    ensure: Mock<() => Promise<AgentLaunchPreferences>>
    launch: Mock
    cancel: Mock
  } => ({
    state: null,
    preferences: { defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    ensure: vi.fn<() => Promise<AgentLaunchPreferences>>(),
    launch: vi.fn(),
    cancel: vi.fn()
  })
)

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => fixture.state } }))
vi.mock('@/lib/workspace/ownership/bot-member-limit', () => ({ workspaceMemberReason: () => null }))
vi.mock('@/components/bots/chats/use-bot-new-chat-launch', () => ({ botNewChatLaunch: vi.fn() }))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: fixture.launch
}))
vi.mock('@/lib/agent-session/launch/pane/agent-tab-launch-context', () => ({
  captureAgentTabLaunchContext: (_worktreeId: string, groupId?: string) => ({
    groupId,
    focusIntent: { request: vi.fn(), cancel: fixture.cancel }
  })
}))
vi.mock('./use-host-agent-launch-preferences', () => ({
  ensureAgentLaunchPreferences: fixture.ensure,
  readAgentLaunchPreferencesForWorktree: () => fixture.preferences,
  readAnsweredAgentLaunchPreferencesForWorkspace: () => fixture.preferences
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  readDetectedAgentsForWorktree: () => [],
  loadDetectedAgentsForWorktree: async () => []
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  acquireAgentLaunchChoices: async () => ({ detected: [] })
}))
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgents: () => undefined,
  readHostStructuredAgentsForRuntime: () => undefined,
  hostStructuredAgentsReadFailed: () => false
}))
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agent-availability', () => ({
  readHostStructuredAgentAvailability: () => ({
    state: 'received',
    byAgent: new Map([
      ['claude', { agent: 'claude', state: 'available', chatProgram: 'available' }]
    ])
  })
}))
vi.mock('@/runtime/rpc/targets/paired-host-client-capabilities', () => ({
  pairedHostClientCapabilities: () => [
    'agent-session.structured.v1',
    'agent-session.structured.client-launch-mode.v1'
  ]
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () =>
    new Map([
      [
        'remote-1',
        {
          status: {
            runtimeId: 'runtime-1',
            capabilities: [
              'agent-session.structured.v1',
              'agent-session.structured.client-launch-mode.v1'
            ]
          }
        }
      ]
    ]),
  readRuntimeHostStatusEntry: () => null,
  runtimeHostStatusEntry: (statuses: Map<string, unknown>, id: string) => statuses.get(id)
}))

const worktreeId = 'repo-1::/workspace'

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these entry points read only ownership, settings and workspace catalog fields.
  fixture.state = {
    settings: { agentDefaultSurface: 'terminal', nativeChatProviders: {} },
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'runtime:remote-1',
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projects: [],
    projectGroups: [],
    runtimeEnvironments: [],
    removedRuntimeEnvironmentIds: [],
    restoredRuntimeHostIdByWorkspaceSessionKey: {}
  } as unknown as AppState
  fixture.preferences = {
    defaultTuiAgent: 'claude',
    disabledTuiAgents: [],
    nativeChatDefaults: { agentDefaultSurface: 'chat', nativeChatProviders: {} }
  }
  fixture.ensure.mockReset().mockResolvedValue(fixture.preferences)
  fixture.launch.mockReset()
  fixture.cancel.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('shortcut host surface', () => {
  it.each([
    {
      name: 'remote Chat',
      remote: true,
      defaults: { agentDefaultSurface: 'chat' as const },
      want: { preferredSurface: 'chat' }
    },
    {
      name: 'per-agent Terminal override',
      remote: true,
      defaults: { agentDefaultSurface: 'chat' as const, nativeChatProviders: { claude: false } },
      want: { requestedSurface: 'terminal' }
    },
    {
      name: 'per-agent Chat override',
      remote: true,
      defaults: { agentDefaultSurface: 'terminal' as const, nativeChatProviders: { claude: true } },
      want: { preferredSurface: 'chat' }
    },
    {
      name: 'remote Terminal',
      remote: true,
      defaults: { agentDefaultSurface: 'terminal' as const },
      want: { requestedSurface: 'terminal' }
    },
    {
      name: 'remote no-choice',
      remote: true,
      defaults: null,
      want: { requestedSurface: 'terminal' }
    },
    {
      name: 'remote unavailable',
      remote: true,
      defaults: undefined,
      want: { requestedSurface: 'terminal' }
    },
    { name: 'local no-owner', remote: false, defaults: undefined, want: {} }
  ])('uses $name for shortcut surface selection', ({ remote, defaults, want }) => {
    expect(
      resolveShortcutSurfaceLaunch(
        { defaultTuiAgent: null, disabledTuiAgents: [], nativeChatDefaults: defaults },
        'claude',
        remote
      )
    ).toEqual(want)
  })

  it('waits for the host surface before launching a known agent in Terminal', async () => {
    vi.useFakeTimers()
    const surface = Promise.withResolvers<AgentLaunchPreferences>()
    fixture.ensure.mockReturnValue(surface.promise)
    launchAgentTabShortcut(worktreeId, { agent: 'claude', groupId: 'pane-1' }, () => true)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.launch).not.toHaveBeenCalled()

    surface.resolve({
      defaultTuiAgent: 'claude',
      disabledTuiAgents: [],
      nativeChatDefaults: { agentDefaultSurface: 'terminal' }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'claude',
        worktreeId,
        groupId: 'pane-1',
        requestedSurface: 'terminal',
        launchSource: 'shortcut'
      })
    )
    expect(fixture.launch.mock.calls[0][0]).not.toHaveProperty('preferredSurface')
  })

  it('cancels a known-agent launch when the pane is left before the host answers', async () => {
    vi.useFakeTimers()
    const surface = Promise.withResolvers<AgentLaunchPreferences>()
    fixture.ensure.mockReturnValue(surface.promise)
    let current = true
    launchAgentTabShortcut(worktreeId, { agent: 'claude' }, () => current)
    current = false
    surface.resolve(fixture.preferences)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.launch).not.toHaveBeenCalled()
    expect(fixture.cancel).toHaveBeenCalled()
  })

  it('keeps local shortcut launch arguments free of surface fields', () => {
    const state = fixture.state!
    state.activeWorkspaceExecutionHostId = 'local'
    launchAgentTabShortcut(worktreeId, { agent: 'claude' }, () => true)
    expect(fixture.launch).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'claude', worktreeId, launchSource: 'shortcut' })
    )
    expect(fixture.launch.mock.calls[0][0]).not.toHaveProperty('preferredSurface')
    expect(fixture.launch.mock.calls[0][0]).not.toHaveProperty('requestedSurface')
    expect(fixture.ensure).not.toHaveBeenCalled()
  })

  it('picks the host chat default even when desktop prefers Terminal', async () => {
    expect(readNewAgentTabDefault(fixture.state!, worktreeId)).toBe('claude')
    await expect(
      resolveDefaultAgentForWorktreeNewTab(() => fixture.state!, worktreeId)
    ).resolves.toBe('claude')
    expect(fixture.state!.settings).toEqual({
      agentDefaultSurface: 'terminal',
      nativeChatProviders: {}
    })
  })

  it.each([null, undefined])(
    'does not inherit desktop Chat for a remote surface without a choice (%s)',
    async (nativeChatDefaults) => {
      fixture.state!.settings = {
        ...fixture.state!.settings!,
        agentDefaultSurface: 'chat',
        nativeChatProviders: { claude: true }
      }
      fixture.preferences = { defaultTuiAgent: 'claude', disabledTuiAgents: [], nativeChatDefaults }
      fixture.ensure.mockResolvedValue(fixture.preferences)
      expect(readNewAgentTabDefault(fixture.state!, worktreeId)).toBeNull()
      await expect(
        resolveDefaultAgentForWorktreeNewTab(() => fixture.state!, worktreeId)
      ).resolves.toBeNull()
    }
  )
})
