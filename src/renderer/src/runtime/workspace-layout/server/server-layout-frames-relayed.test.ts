import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  HOST_GROUP,
  NOW,
  runtimeStatusEntry,
  senderSnapshot,
  settle
} from './testing/server-layout-frames.test-fixture'

const RELAYED_ENV = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: ENV,
  hostEnvironmentId: 'env-mac'
})
const IDLE_RELAYED_ENV = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: ENV,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const BOT_HOME_WS = 'folder:bot-home-1'

type TestMocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  rpcCalls: { method: string; params: unknown }[]
  resyncCalls: { environmentId: string; worktreeId: string }[]
}

const mocks = vi.hoisted((): TestMocks => ({
  streams: null,
  owners: new Map(),
  rpcCalls: [],
  resyncCalls: []
}))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async (environmentId: string, worktreeId: string) => {
    mocks.resyncCalls.push({ environmentId, worktreeId })
  }
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    mocks.rpcCalls.push({ method, params })
    return { ok: true }
  }
}))

function chatTab(id: string, sessionId: string, title: string): PublishedTab {
  return {
    id,
    kind: 'agent-session',
    entityId: sessionId,
    executionHostId: 'local',
    createdAt: NOW,
    customTitle: title,
    color: null,
    isPinned: false,
    isPreview: false
  }
}

function layoutFor(worktreeId: string, tabs: PublishedTab[]): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: HOST_GROUP, tabIds: tabs.map((tab) => tab.id) }],
    groupLayout: { type: 'leaf', groupId: HOST_GROUP },
    tabs,
    editorFiles: [],
    browserTabs: []
  }
}

function setWebClientFlag(value: boolean | undefined): void {
  const globalObj = globalThis as { __ORCA_WEB_CLIENT__?: boolean }
  if (value === undefined) {
    delete globalObj.__ORCA_WEB_CLIENT__
  } else {
    globalObj.__ORCA_WEB_CLIENT__ = value
  }
}

describe('server layout frames for Orca Web and relayed paired servers', () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    mocks.rpcCalls.length = 0
    mocks.resyncCalls.length = 0
    setRelayedWslHosts([])
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    harness.uninstallAll()
    setRelayedWslHosts([])
    setWebClientFlag(undefined)
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setFrameDrawnServerWorkspaces(RELAYED_ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    setPureClientServerEnvironment(RELAYED_ENV, null)
    vi.unstubAllGlobals()
  })

  it('on Orca Web subscribes directly to paired and relayed hosts without params.environmentId and draws relayed bot Home Chat and side chats', async () => {
    setWebClientFlag(true)
    const store = createTestStore()
    mocks.owners.set(BOT_HOME_WS, RELAYED_ENV)
    setRelayedWslHosts([
      {
        environmentId: RELAYED_ENV,
        pairedEnvironmentId: ENV,
        pairedName: 'orca-ha',
        label: 'mac-studio',
        distro: '',
        pairedServer: true,
        relay: 'ready'
      }
    ])

    harness.setServers(store, [CAPABLE])
    harness.install(store)
    store.getState().setRuntimeEnvironmentStatus(RELAYED_ENV, runtimeStatusEntry('rt-mac', true))

    expect(mocks.streams!.all).toHaveLength(2)
    const [primaryStream, relayedStream] = mocks.streams!.all
    // Orca Web has no local desktop main (windowKey is absent on paired servers), so both streams
    // must target the environment directly without params.environmentId (which servers refuse as forbidden).
    expect(primaryStream.target).toEqual({ kind: 'environment', environmentId: ENV })
    expect(primaryStream.params).toEqual({})
    expect(relayedStream.target).toEqual({ kind: 'environment', environmentId: RELAYED_ENV })
    expect(relayedStream.params).toEqual({})

    const sender = mainLayoutFrameSender()
    mocks.streams!.send(
      relayedStream,
      senderSnapshot(
        sender,
        {
          [BOT_HOME_WS]: layoutFor(BOT_HOME_WS, [
            chatTab('tab-home', 'session-home', 'Home Chat'),
            chatTab('tab-side', 'session-side', 'Side Chat')
          ])
        },
        1
      )
    )
    await settle()

    expect(isFrameDrawnServerWorkspace(RELAYED_ENV, BOT_HOME_WS)).toBe(true)
    const tabs = store.getState().unifiedTabsByWorktree[BOT_HOME_WS] ?? []
    expect(tabs.map((tab) => ({ entityId: tab.entityId, host: tab.executionHostId }))).toEqual([
      { entityId: 'session-home', host: toRuntimeExecutionHostId(RELAYED_ENV) },
      { entityId: 'session-side', host: toRuntimeExecutionHostId(RELAYED_ENV) }
    ])
  })

  it('on Desktop keeps local main fanout for paired servers, subscribes directly for followable relayed hosts, and skips idle relayed hosts', () => {
    setWebClientFlag(undefined)
    const store = createTestStore()
    setRelayedWslHosts([
      {
        environmentId: RELAYED_ENV,
        pairedEnvironmentId: ENV,
        pairedName: 'orca-ha',
        label: 'mac-studio',
        distro: '',
        pairedServer: true,
        relay: 'ready'
      },
      {
        environmentId: IDLE_RELAYED_ENV,
        pairedEnvironmentId: ENV,
        pairedName: 'orca-ha',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        idle: true
      }
    ])

    harness.setServers(store, [CAPABLE])
    harness.install(store)
    store.getState().setRuntimeEnvironmentStatus(RELAYED_ENV, runtimeStatusEntry('rt-mac', true))
    store
      .getState()
      .setRuntimeEnvironmentStatus(IDLE_RELAYED_ENV, runtimeStatusEntry('rt-wsl', true))

    expect(mocks.streams!.all).toHaveLength(2)
    expect(mocks.streams!.all[0].target).toEqual({ kind: 'local' })
    expect(mocks.streams!.all[0].params).toEqual({ environmentId: ENV })
    expect(mocks.streams!.all[1].target).toEqual({
      kind: 'environment',
      environmentId: RELAYED_ENV
    })
    expect(mocks.streams!.all[1].params).toEqual({})
  })
})
