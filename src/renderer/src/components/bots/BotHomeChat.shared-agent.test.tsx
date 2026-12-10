// @vitest-environment happy-dom

import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  clearHostSessionMirrorHydration,
  markHostSessionMirrorWorktreeHydrated
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import { runtimeCompatibilityChecks } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { BotHomeChat } from './BotHomeChat'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import type { Bot } from '../../../../shared/bot-types'
import type { SharedBotHostView } from '../../../../shared/bots/shared-bot-hosts'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../shared/remote-runtime/protocol/protocol-version'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

vi.mock('@/lib/agent-session/launch/inventory/useDetectedAgents', () => ({
  useDetectedAgents: vi.fn()
}))
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => ({ kind: 'local', worktreeId: 'detection-target' })
}))

const FOLDER_ID = '555ad402-d19d-41c0-8bd5-f440de57d16b'
const WORKSPACE = folderWorkspaceKey(FOLDER_ID)
const SHARED_ENV = '4abc191a-7c11-426c-af50-cf04c82b8deb'
const PAIRED_ENV = '99999999-1111-4222-8333-444444444444'
const HOME_SESSION = 'ec9065df-8141-47e4-9b97-29c197668c18'
const HOME_TAB = `structured-agent-session-${HOME_SESSION}`
const TERMINAL_TAB = 'web-terminal-689a4158-7a43-483b-97a2-10d3384fbd21'
const GROUP = 'group-1'

const STATUS = {
  runtimeId: 'rt-1',
  graphStatus: 'ready',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  capabilities: [STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY],
  appVersion: '1.0.0',
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
}

/** As its host lists it; the catalog stamps the host it came from. */
function hostAgent(): Bot {
  return {
    id: 'bot-1',
    name: 'Builder',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'builder',
    folderWorkspaceId: FOLDER_ID,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: HOME_SESSION,
    createdAt: 1,
    updatedAt: 1
  }
}

function tab(id: string, overrides: Partial<Tab>): Tab {
  return {
    id,
    entityId: id,
    groupId: GROUP,
    worktreeId: WORKSPACE,
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

function homeTab(environmentId: string): Tab {
  return tab(HOME_TAB, {
    contentType: 'agent-session',
    entityId: HOME_SESSION,
    executionHostId: toRuntimeExecutionHostId(environmentId),
    agentSessionAgent: 'claude',
    isPinned: true
  })
}

/** The host's mirror adding Home to this window's list, leaving its selection as it was. */
function mirrorHomeAdded(environmentId: string): void {
  const state = useAppStore.getState()
  const home = homeTab(environmentId)
  const [group] = state.groupsByWorktree[WORKSPACE] ?? []
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WORKSPACE]: [home, ...(state.unifiedTabsByWorktree[WORKSPACE] ?? [])]
    },
    groupsByWorktree: { [WORKSPACE]: [{ ...group!, tabOrder: [home.id, ...group!.tabOrder] }] }
  })
}

/** This window on the agent's page with the terminal selected; `withHome` says whether Home is open. */
function seedSelectedTerminal(environmentId: string, withHome: boolean): void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const home = homeTab(environmentId)
  const terminal = tab(TERMINAL_TAB, { executionHostId: hostId, sortOrder: 1 })
  const tabs = withHome ? [home, terminal] : [terminal]
  useAppStore.setState({
    workspaceSessionReady: true,
    settings: createGlobalSettingsFixture({ botsEnabled: true }),
    activeWorktreeId: WORKSPACE,
    unifiedTabsByWorktree: { [WORKSPACE]: tabs },
    groupsByWorktree: {
      [WORKSPACE]: [
        {
          id: GROUP,
          worktreeId: WORKSPACE,
          activeTabId: TERMINAL_TAB,
          tabOrder: tabs.map((t) => t.id)
        }
      ]
    },
    activeGroupIdByWorktree: { [WORKSPACE]: GROUP },
    activeTabIdByWorktree: { [WORKSPACE]: TERMINAL_TAB },
    activeTabTypeByWorktree: { [WORKSPACE]: 'terminal' },
    activeTabType: 'terminal'
  })
}

function selection() {
  const state = useAppStore.getState()
  return {
    group: state.groupsByWorktree[WORKSPACE]?.[0]?.activeTabId,
    type: state.activeTabTypeByWorktree[WORKSPACE]
  }
}

const sharedHost = (environmentId: string): SharedBotHostView => ({
  environmentId,
  shareId: `share-${environmentId}`,
  botId: 'bot-1',
  botName: 'Builder',
  ownerName: 'Owner',
  link: 'live',
  holds: true,
  held: []
})

let hostCalls: { selector: string; method: string }[]

function installHosts(shared: readonly string[]): void {
  hostCalls = []
  const hosts = shared.map(sharedHost)
  vi.stubGlobal('api', {
    ...window.api,
    folderWorkspaces: { list: vi.fn(async () => []) },
    // This computer lists no agents of its own.
    runtime: {
      ...window.api?.runtime,
      call: vi.fn(async () => ({ ok: true, result: { bots: [], botsEnabled: true } }))
    },
    sharedBotHosts: {
      list: vi.fn(async () => ({ hosts, sharing: true, requests: [] })),
      onChanged: vi.fn(() => () => {})
    },
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      getStatus: vi.fn(async () => ({ ok: true, result: STATUS })),
      call: vi.fn(async (request: { selector: string; method: string }) => {
        hostCalls.push({ selector: request.selector, method: request.method })
        if (request.method === 'status.get') {
          return { ok: true, result: STATUS }
        }
        if (request.method === 'bots.chat.open') {
          return { ok: true, result: { sessionId: HOME_SESSION } }
        }
        if (request.method === 'orchestration.partyLocation') {
          return {
            ok: true,
            result: { location: { kind: 'chat', sessionId: HOME_SESSION, worktreeId: WORKSPACE } }
          }
        }
        if (request.method === 'agentSession.reveal') {
          mirrorHomeAdded(request.selector.replace(/^runtime:/, ''))
          return {
            ok: true,
            result: { ok: true, sessionId: HOME_SESSION, workspaceId: WORKSPACE, agent: 'claude' }
          }
        }
        if (request.method === 'bots.list') {
          return { ok: true, result: { bots: [hostAgent()], botsEnabled: true } }
        }
        return { ok: true, result: {} }
      })
    }
  })
}

async function mountOn(environmentId: string): Promise<void> {
  const hostId = toRuntimeExecutionHostId(environmentId)
  setBotHostListing({
    hosts: [
      { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
      { hostId, state: 'live' }
    ],
    updateNeeded: []
  })
  publishBots([hostAgent()], undefined, hostId)
  unmount = render(<BotHomeChat workspaceId={WORKSPACE} />).unmount
  await act(async () => {
    // One task turn: every host call the mount started (all promise-chained) has settled.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const hostMethods = (environmentId: string) =>
  hostCalls.filter((call) => call.selector.includes(environmentId)).map((call) => call.method)

let uninstall: () => void = () => {}
let unmount: () => void = () => {}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  unmount()
  unmount = () => {}
  uninstall()
  uninstall = () => {}
  clearHostSessionMirrorHydration(SHARED_ENV)
  runtimeCompatibilityChecks.clear()
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
  publishBots([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("opening a shared agent's page", () => {
  async function onSharedAgent(withHome: boolean): Promise<void> {
    installHosts([SHARED_ENV])
    uninstall = installSharedBotHostCatalog()
    await act(async () => {
      await Promise.resolve()
    })
    seedSelectedTerminal(SHARED_ENV, withHome)
    markHostSessionMirrorWorktreeHydrated(SHARED_ENV, WORKSPACE)
  }

  it('keeps the selected tab here and on the host when Home is already open', async () => {
    await onSharedAgent(true)
    await mountOn(SHARED_ENV)

    expect(selection()).toEqual({ group: TERMINAL_TAB, type: 'terminal' })
    expect(hostMethods(SHARED_ENV)).not.toContain('session.tabs.activate')
    expect(hostMethods(SHARED_ENV)).not.toContain('bots.chat.open')
  })

  it('adds a missing Home without selecting it, here or on the host', async () => {
    await onSharedAgent(false)
    await mountOn(SHARED_ENV)

    await vi.waitFor(() =>
      expect(useAppStore.getState().unifiedTabsByWorktree[WORKSPACE]?.map((t) => t.id)).toContain(
        HOME_TAB
      )
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(selection()).toEqual({ group: TERMINAL_TAB, type: 'terminal' })
    expect(hostMethods(SHARED_ENV)).not.toContain('session.tabs.activate')
  })

  it("waits for the host's first mirror before deciding Home is missing", async () => {
    installHosts([SHARED_ENV])
    uninstall = installSharedBotHostCatalog()
    await act(async () => {
      await Promise.resolve()
    })
    seedSelectedTerminal(SHARED_ENV, false)
    await mountOn(SHARED_ENV)
    expect(hostMethods(SHARED_ENV)).toEqual([])

    // The first mirror lands with Home still missing: only now is it added, still unselected.
    act(() => markHostSessionMirrorWorktreeHydrated(SHARED_ENV, WORKSPACE))
    await vi.waitFor(() =>
      expect(useAppStore.getState().unifiedTabsByWorktree[WORKSPACE]?.map((t) => t.id)).toContain(
        HOME_TAB
      )
    )
    expect(selection()).toEqual({ group: TERMINAL_TAB, type: 'terminal' })
    expect(hostMethods(SHARED_ENV)).not.toContain('session.tabs.activate')
  })

  it("leaves a paired server's agent as before: its host shows Home, nothing is selected here", async () => {
    installHosts([])
    uninstall = installSharedBotHostCatalog()
    await act(async () => {
      await Promise.resolve()
    })
    seedSelectedTerminal(PAIRED_ENV, true)
    await mountOn(PAIRED_ENV)

    expect(hostMethods(PAIRED_ENV)).toContain('bots.chat.open')
    expect(hostMethods(PAIRED_ENV)).not.toContain('session.tabs.activate')
    expect(selection()).toEqual({ group: TERMINAL_TAB, type: 'terminal' })
  })
})

it("starts detecting this computer's agents for the agent's workspace when its Home mounts", async () => {
  installHosts([])
  uninstall = installSharedBotHostCatalog()
  seedSelectedTerminal(PAIRED_ENV, true)
  publishBots([hostAgent()])
  unmount = render(<BotHomeChat workspaceId={WORKSPACE} />).unmount

  expect(useDetectedAgents).toHaveBeenCalledWith(
    { kind: 'local', worktreeId: 'detection-target' },
    'enabled'
  )
})
