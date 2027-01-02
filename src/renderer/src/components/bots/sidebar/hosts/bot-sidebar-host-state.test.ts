// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups, retainListedBotGroupHosts } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { BOT_FOLDER_KEY } from '@/components/bots/folders/bot-folder-preference'
import { saveBotPins } from '@/components/bots/sidebar/ordering/bot-pins'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '#shared/bot-types'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { canRevealBotSidebarEntry, revealBotSidebarRow } from '../reveal-bot-sidebar-row'
import { isCreatedBotHostVisible } from '../use-sidebar-bot-creation'
import * as botSidebarHostState from './bot-sidebar-host-state'
import {
  readEffectiveBotsVisibleHostIds,
  resolveBotHostSectionKeyForReveal
} from './bot-sidebar-host-state'

function makeLocalBot(id: string): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeRuntimeEnv(
  id: string,
  name: string,
  sshTargetId?: string
): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id,
    ...(sshTargetId
      ? {
          orcadDeployment: {
            kind: 'ssh' as const,
            sshTargetId,
            sshTargetGeneration: 1,
            localPort: 2222,
            remotePort: 2222
          }
        }
      : {})
  }
}

describe('bot-sidebar-host-state and reveal integration', () => {
  const originalState = useAppStore.getState()

  beforeEach(() => {
    vi.stubGlobal('api', {
      ui: { set: vi.fn().mockResolvedValue(undefined) }
    })
    localStorage.removeItem(BOT_FOLDER_KEY)
    saveBotPins(() => ({ keys: [], folded: false }))
    setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, true)
    retainListedBotGroupHosts()
  })

  afterEach(() => {
    useAppStore.setState(originalState, true)
    localStorage.removeItem(BOT_FOLDER_KEY)
    saveBotPins(() => ({ keys: [], folded: false }))
    setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, true)
    retainListedBotGroupHosts()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('applies effective host fallback to Cmd+K reveal and sidebar reveal target when a paired remote host loses its last bot', () => {
    const localBot = makeLocalBot('local-bot')
    const localHome = makeFolderWorkspace({
      id: localBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: localBot.name,
      folderPath: '/bots/local-bot',
      executionHostId: 'local'
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: 'runtime:m4', state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    publishBots([localBot], { threadReplies: false, webhooks: undefined }, 'local')
    publishBots([], { threadReplies: false, webhooks: undefined }, 'runtime:m4')
    publishBotGroups([], 'local')
    publishBotGroups([], 'runtime:m4')

    useAppStore.setState({
      sidebarOpen: true,
      activeView: 'terminal',
      activeWorktreeId: folderWorkspaceKey(localHome.id),
      activeWorkspaceKey: folderWorkspaceKey(localHome.id),
      activeWorkspaceExecutionHostId: 'local',
      collapsedGroups: new Set(),
      folderWorkspaces: [localHome],
      runtimeEnvironments: [makeRuntimeEnv('m4', 'Work Mac')],
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
      // Stored filter still names paired remote host that now runs zero bots.
      botsVisibleHostIds: ['runtime:m4']
    })

    const state = useAppStore.getState()
    expect(readEffectiveBotsVisibleHostIds({ state })).toBeNull()
    expect(
      canRevealBotSidebarEntry(
        {
          kind: 'bot',
          paused: false,
          hostId: 'local',
          homeWorkspaceKey: folderWorkspaceKey(localHome.id)
        },
        'local/local-bot'
      )
    ).toBe(true)

    const target = readSidebarRevealTarget()
    expect(target.section).toBe('bots')
    if (target.section === 'bots') {
      expect(target.entryKey).toBe('local/local-bot')
    }
  })

  it('ignores raw remote bots without loaded or kept homes when deriving reveal visibility, and retains the filter once their home loads', () => {
    const localBot = makeLocalBot('local-bot')
    const remoteBot = makeLocalBot('remote-bot')
    const localHome = makeFolderWorkspace({
      id: localBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: localBot.name,
      folderPath: '/bots/local-bot',
      executionHostId: 'local'
    })
    const remoteHome = makeFolderWorkspace({
      id: remoteBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: remoteBot.name,
      folderPath: '/bots/remote-bot',
      executionHostId: 'runtime:m4'
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: 'runtime:m4', state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    publishBots([localBot], { threadReplies: false, webhooks: undefined }, 'local')
    // Remote bot exists in raw catalog, but its home workspace is NOT in folderWorkspaces yet.
    publishBots([remoteBot], { threadReplies: false, webhooks: undefined }, 'runtime:m4')
    publishBotGroups([], 'local')
    publishBotGroups([], 'runtime:m4')

    useAppStore.setState({
      sidebarOpen: true,
      activeView: 'terminal',
      activeWorktreeId: folderWorkspaceKey(localHome.id),
      activeWorkspaceKey: folderWorkspaceKey(localHome.id),
      activeWorkspaceExecutionHostId: 'local',
      collapsedGroups: new Set(),
      folderWorkspaces: [localHome],
      runtimeEnvironments: [makeRuntimeEnv('m4', 'Work Mac')],
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
      botsVisibleHostIds: ['runtime:m4']
    })

    expect(readEffectiveBotsVisibleHostIds({ state: useAppStore.getState() })).toBeNull()
    expect(
      canRevealBotSidebarEntry(
        {
          kind: 'bot',
          paused: false,
          hostId: 'local',
          homeWorkspaceKey: folderWorkspaceKey(localHome.id)
        },
        'local/local-bot'
      )
    ).toBe(true)
    const fallbackTarget = readSidebarRevealTarget()
    expect(fallbackTarget.section).toBe('bots')
    if (fallbackTarget.section === 'bots') {
      expect(fallbackTarget.entryKey).toBe('local/local-bot')
    }

    // Once the remote bot home resolves, the stored remote filter applies again and hides Local.
    useAppStore.setState({ folderWorkspaces: [localHome, remoteHome] })
    expect(readEffectiveBotsVisibleHostIds({ state: useAppStore.getState() })).toEqual([
      'runtime:m4'
    ])
    expect(
      canRevealBotSidebarEntry(
        {
          kind: 'bot',
          paused: false,
          hostId: 'local',
          homeWorkspaceKey: folderWorkspaceKey(localHome.id)
        },
        'local/local-bot'
      )
    ).toBe(false)
  })

  it('unfolds the canonical merged host section only for loose grouped rows, not pinned, foldered, or flat-sorted rows', () => {
    const mergedEnv = makeRuntimeEnv('m4', 'Work Mac', 'm4')
    const unmergedEnv = makeRuntimeEnv('linux', 'Linux Box')
    const localBot = makeLocalBot('local-bot')
    const looseRemoteBot = makeLocalBot('bot-a')
    const pinnedRemoteBot = makeLocalBot('bot-pinned')
    const folderedRemoteBot = makeLocalBot('bot-foldered')
    const linuxBot = makeLocalBot('bot-b')

    const homes = [
      makeFolderWorkspace({
        id: localBot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: localBot.name,
        folderPath: '/bots/local-bot',
        executionHostId: 'local'
      }),
      makeFolderWorkspace({
        id: looseRemoteBot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: looseRemoteBot.name,
        folderPath: '/bots/bot-a',
        executionHostId: 'ssh:m4'
      }),
      makeFolderWorkspace({
        id: pinnedRemoteBot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: pinnedRemoteBot.name,
        folderPath: '/bots/bot-pinned',
        executionHostId: 'ssh:m4'
      }),
      makeFolderWorkspace({
        id: folderedRemoteBot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: folderedRemoteBot.name,
        folderPath: '/bots/bot-foldered',
        executionHostId: 'ssh:m4'
      }),
      makeFolderWorkspace({
        id: linuxBot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: linuxBot.name,
        folderPath: '/bots/bot-b',
        executionHostId: 'runtime:linux'
      })
    ]

    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: 'ssh:m4', state: 'live' },
          { hostId: 'runtime:linux', state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    publishBots([localBot], { threadReplies: false, webhooks: undefined }, 'local')
    publishBots(
      [looseRemoteBot, pinnedRemoteBot, folderedRemoteBot],
      { threadReplies: false, webhooks: undefined },
      'ssh:m4'
    )
    publishBots([linuxBot], { threadReplies: false, webhooks: undefined }, 'runtime:linux')
    publishBotGroups([], 'local')
    publishBotGroups([], 'ssh:m4')
    publishBotGroups([], 'runtime:linux')

    saveBotPins(() => ({ keys: ['ssh:m4/bot-pinned'], folded: false }))
    localStorage.setItem(
      BOT_FOLDER_KEY,
      JSON.stringify({
        folders: [
          {
            id: 'f-remote',
            name: 'Remote Folder',
            icon: 'Layers',
            folded: false,
            keys: ['ssh:m4/bot-foldered']
          }
        ],
        loose: []
      })
    )

    useAppStore.setState({
      runtimeEnvironments: [mergedEnv, unmergedEnv],
      sshTargetLabels: new Map([['m4', 'Work Mac']]),
      sshConnectionStates: new Map(),
      repos: [],
      folderWorkspaces: homes,
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' },
      botsVisibleHostIds: null,
      collapsedGroups: new Set(['bot-host:runtime:m4', 'bot-host:runtime:linux'])
    })

    // Pinned and foldered rows sit outside host sections, so revealing them keeps bot-host:runtime:m4 folded.
    expect(
      resolveBotHostSectionKeyForReveal({
        sidebarKey: 'ssh:m4/bot-pinned',
        state: useAppStore.getState()
      })
    ).toBeNull()
    expect(
      resolveBotHostSectionKeyForReveal({
        sidebarKey: 'ssh:m4/bot-foldered',
        state: useAppStore.getState()
      })
    ).toBeNull()

    revealBotSidebarRow({
      sidebarKey: 'ssh:m4/bot-pinned',
      isCurrent: () => true,
      focusName: false,
      defer: false,
      getList: () => null
    })()
    revealBotSidebarRow({
      sidebarKey: 'ssh:m4/bot-foldered',
      isCurrent: () => true,
      focusName: false,
      defer: false,
      getList: () => null
    })()
    expect(useAppStore.getState().collapsedGroups.has('bot-host:runtime:m4')).toBe(true)

    // In Smart (flat) sort, host sections are not rendered, so revealing a loose row must not mutate fold state.
    useAppStore.setState({
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' }
    })
    expect(
      resolveBotHostSectionKeyForReveal({
        sidebarKey: 'ssh:m4/bot-a',
        state: useAppStore.getState()
      })
    ).toBeNull()
    revealBotSidebarRow({
      sidebarKey: 'ssh:m4/bot-a',
      isCurrent: () => true,
      focusName: false,
      defer: false,
      getList: () => null
    })()
    expect(useAppStore.getState().collapsedGroups.has('bot-host:runtime:m4')).toBe(true)

    // Back in Name (grouped) sort, revealing loose ssh:m4/bot-a resolves canonical bot-host:runtime:m4 and unfolds it.
    useAppStore.setState({
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' }
    })
    expect(
      resolveBotHostSectionKeyForReveal({
        sidebarKey: 'ssh:m4/bot-a',
        state: useAppStore.getState()
      })
    ).toBe('bot-host:runtime:m4')
    expect(
      resolveBotHostSectionKeyForReveal({
        sidebarKey: 'runtime:linux/bot-b',
        state: useAppStore.getState()
      })
    ).toBe('bot-host:runtime:linux')

    revealBotSidebarRow({
      sidebarKey: 'ssh:m4/bot-a',
      isCurrent: () => true,
      focusName: false,
      defer: false,
      getList: () => null
    })()

    const collapsedAfter = useAppStore.getState().collapsedGroups
    expect(collapsedAfter.has('bot-host:runtime:m4')).toBe(false)
    expect(collapsedAfter.has('bot-host:ssh:m4')).toBe(false)
    expect(collapsedAfter.has('bot-host:runtime:linux')).toBe(true)
  })

  it('uses the effective host filter when checking created-bot visibility in a folder', () => {
    const localBot = makeLocalBot('local-bot')
    const remoteBot = makeLocalBot('remote-bot')
    const localHome = makeFolderWorkspace({
      id: localBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: localBot.name,
      folderPath: '/bots/local-bot',
      executionHostId: 'local'
    })
    const remoteHome = makeFolderWorkspace({
      id: remoteBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: remoteBot.name,
      folderPath: '/bots/remote-bot',
      executionHostId: 'runtime:m4'
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: 'runtime:m4', state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    publishBots([localBot], { threadReplies: false, webhooks: undefined }, 'local')
    publishBots([], { threadReplies: false, webhooks: undefined }, 'runtime:m4')
    publishBotGroups([], 'local')
    publishBotGroups([], 'runtime:m4')

    useAppStore.setState({
      folderWorkspaces: [localHome],
      runtimeEnvironments: [makeRuntimeEnv('m4', 'Work Mac')],
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
      botsVisibleHostIds: ['runtime:m4']
    })

    // Remote host has no bots, so effective filter falls back to All and local creation stays visible.
    expect(isCreatedBotHostVisible({ id: localBot.id, hostId: 'local' })).toBe(true)

    // Once runtime:m4 has a resolved bot, the stored remote filter actively hides local creations.
    publishBots([remoteBot], { threadReplies: false, webhooks: undefined }, 'runtime:m4')
    useAppStore.setState({ folderWorkspaces: [localHome, remoteHome] })
    expect(isCreatedBotHostVisible({ id: localBot.id, hostId: 'local' })).toBe(false)
    expect(isCreatedBotHostVisible({ id: remoteBot.id, hostId: 'runtime:m4' })).toBe(true)
  })

  it('caches effective Bots host scope across unrelated store writes and invalidates on relevant host, list, or shared-host changes', () => {
    const localBot = makeLocalBot('local-bot')
    const remoteBot = makeLocalBot('remote-bot')
    const localHome = makeFolderWorkspace({
      id: localBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: localBot.name,
      folderPath: '/bots/local-bot',
      executionHostId: 'local'
    })
    const remoteHome = makeFolderWorkspace({
      id: remoteBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: remoteBot.name,
      folderPath: '/bots/remote-bot',
      executionHostId: 'runtime:m4'
    })
    const sharedListeners: ((state: SharedBotHostsState) => void)[] = []
    vi.stubGlobal('api', {
      ui: { set: vi.fn().mockResolvedValue(undefined) },
      sharedBotHosts: {
        list: vi.fn().mockResolvedValue({ sharing: true, hosts: [], requests: [] }),
        onChanged: vi.fn((cb: (state: SharedBotHostsState) => void) => {
          sharedListeners.push(cb)
          return () => {
            const index = sharedListeners.indexOf(cb)
            if (index !== -1) {
              sharedListeners.splice(index, 1)
            }
          }
        })
      }
    })
    const uninstallShared = installSharedBotHostCatalog()
    try {
      setBotHostListing(
        {
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId: 'runtime:m4', state: 'live' }
          ],
          updateNeeded: []
        },
        undefined,
        true
      )
      publishBots([localBot], { threadReplies: false, webhooks: undefined }, 'local')
      publishBots([remoteBot], { threadReplies: false, webhooks: undefined }, 'runtime:m4')
      publishBotGroups([], 'local')
      publishBotGroups([], 'runtime:m4')

      useAppStore.setState({
        sidebarOpen: true,
        activeView: 'terminal',
        activeWorktreeId: folderWorkspaceKey(localHome.id),
        activeWorkspaceKey: folderWorkspaceKey(localHome.id),
        activeWorkspaceExecutionHostId: 'local',
        collapsedGroups: new Set(),
        folderWorkspaces: [localHome, remoteHome],
        runtimeEnvironments: [makeRuntimeEnv('m4', 'Work Mac')],
        botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
        botsVisibleHostIds: ['runtime:m4']
      })

      const resolveSpy = vi.spyOn(botSidebarHostState, 'readEffectiveBotsVisibleHostIds')

      const hidden = readSidebarRevealTarget()
      expect(hidden).toEqual({ section: 'none', reason: 'bot-hidden' })
      expect(resolveSpy).toHaveBeenCalledTimes(1)

      // Unrelated store writes must hit the cache and avoid recomputing the host scope.
      useAppStore.setState({ sidebarOpen: false })
      expect(readSidebarRevealTarget()).toEqual({ section: 'none', reason: 'bot-hidden' })
      useAppStore.setState({ sidebarOpen: true })
      expect(readSidebarRevealTarget()).toEqual({ section: 'none', reason: 'bot-hidden' })
      expect(resolveSpy).toHaveBeenCalledTimes(1)

      // Removing remoteHome changes resolved entries -> cache invalidates and falls back to All.
      useAppStore.setState({ folderWorkspaces: [localHome] })
      const fallback = readSidebarRevealTarget()
      expect(fallback.section).toBe('bots')
      expect(resolveSpy).toHaveBeenCalledTimes(2)

      // Flipping listsRead false -> true invalidates cache cleanly.
      setBotHostListing(
        {
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId: 'runtime:m4', state: 'live' }
          ],
          updateNeeded: []
        },
        undefined,
        false
      )
      expect(readSidebarRevealTarget()).toEqual({ section: 'none', reason: 'bot-hidden' })
      expect(resolveSpy).toHaveBeenCalledTimes(3)

      setBotHostListing(
        {
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId: 'runtime:m4', state: 'live' }
          ],
          updateNeeded: []
        },
        undefined,
        true
      )
      expect(readSidebarRevealTarget().section).toBe('bots')
      expect(resolveSpy).toHaveBeenCalledTimes(4)

      // Restoring remoteHome, then mutating host registry inputs and shared hosts invalidates cache.
      useAppStore.setState({ folderWorkspaces: [localHome, remoteHome] })
      expect(readSidebarRevealTarget()).toEqual({ section: 'none', reason: 'bot-hidden' })
      expect(resolveSpy).toHaveBeenCalledTimes(5)

      useAppStore.setState({ runtimeEnvironments: [makeRuntimeEnv('m4', 'Work Mac 2')] })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(6)

      useAppStore.setState({ repos: [] })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(7)

      useAppStore.setState({ sshTargetLabels: new Map() })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(8)

      useAppStore.setState({ sshConnectionStates: new Map() })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(9)

      useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(10)

      useAppStore.setState({ settings: createGlobalSettingsFixture() })
      readSidebarRevealTarget()
      expect(resolveSpy).toHaveBeenCalledTimes(11)

      // Marking runtime:m4 as a shared bot host invalidates cache so it is excluded from own hosts.
      for (const notifyShared of sharedListeners) {
        notifyShared({
          sharing: true,
          hosts: [
            {
              shareId: 'share-1',
              environmentId: 'm4',
              botId: remoteBot.id,
              botName: remoteBot.name,
              ownerName: 'Teammate',
              link: 'live',
              placedAt: 1,
              holds: false,
              held: []
            }
          ],
          requests: []
        })
      }
      expect(readSidebarRevealTarget().section).toBe('bots')
      expect(resolveSpy).toHaveBeenCalledTimes(12)

      // Returning to All hosts (null) takes the fast path without invoking the resolver.
      useAppStore.setState({ botsVisibleHostIds: null })
      expect(readSidebarRevealTarget().section).toBe('bots')
      expect(resolveSpy).toHaveBeenCalledTimes(12)
    } finally {
      uninstallShared()
    }
  })
})
