// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups, retainListedBotGroupHosts } from '@/lib/bot-group-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import type { Bot } from '#shared/bot-types'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { canRevealBotSidebarEntry, revealBotSidebarRow } from '../reveal-bot-sidebar-row'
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
    setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, true)
    retainListedBotGroupHosts()
  })

  afterEach(() => {
    useAppStore.setState(originalState, true)
    setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, true)
    retainListedBotGroupHosts()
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

  it('resolves the canonical merged host section key and unfolds bot-host:runtime:m4 when revealing ssh:m4/bot-a', () => {
    const mergedEnv = makeRuntimeEnv('m4', 'Work Mac', 'm4')
    const unmergedEnv = makeRuntimeEnv('linux', 'Linux Box')

    useAppStore.setState({
      runtimeEnvironments: [mergedEnv, unmergedEnv],
      sshTargetLabels: new Map([['m4', 'Work Mac']]),
      sshConnectionStates: new Map(),
      repos: [],
      collapsedGroups: new Set(['bot-host:runtime:m4', 'bot-host:runtime:linux'])
    })

    const state = useAppStore.getState()
    expect(resolveBotHostSectionKeyForReveal({ sidebarKey: 'ssh:m4/bot-a', state })).toBe(
      'bot-host:runtime:m4'
    )
    expect(resolveBotHostSectionKeyForReveal({ sidebarKey: 'runtime:linux/bot-b', state })).toBe(
      'bot-host:runtime:linux'
    )

    const cancel = revealBotSidebarRow({
      sidebarKey: 'ssh:m4/bot-a',
      isCurrent: () => true,
      focusName: false,
      defer: false,
      getList: () => null
    })
    cancel()

    const collapsedAfter = useAppStore.getState().collapsedGroups
    expect(collapsedAfter.has('bot-host:runtime:m4')).toBe(false)
    expect(collapsedAfter.has('bot-host:ssh:m4')).toBe(false)
    expect(collapsedAfter.has('bot-host:runtime:linux')).toBe(true)
  })
})
