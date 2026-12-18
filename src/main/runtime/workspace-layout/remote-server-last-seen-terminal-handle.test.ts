import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { REMOTE_SERVER_LAST_SEEN_FILE_NAME } from './remote-server-last-seen-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'

const ENV_ID = 'env-reattach'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const WS_REMOTE = 'repo-r::/srv/ws-reattach'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function diffLayout(a: PublishedWorkspaceLayout, b: PublishedWorkspaceLayout) {
  return diffPublishedLayouts(WS_REMOTE, indexPublishedLayout(a), indexPublishedLayout(b), b)!
}

describe('offline last-seen saved terminalHandle retention', () => {
  const tempDirs: string[] = []
  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-last-seen-handle-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retains a terminalHandle bound in a later records frame across offline restart while stripping server-local and non-live pane state', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
    const commits: string[] = []
    const offCommit = manager.onLayoutCommitted((envId) => commits.push(envId))
    const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        emitter.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-reattach' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })
    manager.handleStatus({
      environmentId: ENV_ID,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'rt-reattach',
        capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0
      }
    })

    const emptyWs: PublishedWorkspaceLayout = {
      worktreeId: WS_REMOTE,
      groups: [],
      tabs: [],
      editorFiles: [],
      browserTabs: []
    }
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-reattach',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: emptyWs }]
    })
    manager.setHandoverSettled(ENV_ID, true)
    expect(commits).toHaveLength(1)

    // Frame 2: two terminal tabs created (one starting, one sleeping with a stale handle).
    const unboundWs: PublishedWorkspaceLayout = {
      ...emptyWs,
      groups: [{ id: 'g-1', tabIds: ['tab-live', 'tab-slept'] }],
      tabs: [
        {
          id: 'tab-live',
          kind: 'terminal',
          entityId: 'tab-live',
          executionHostId: 'local',
          createdAt: 1,
          customTitle: 'Live Shell',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, ptyId: 'server-pty-1', status: 'starting' }]
          }
        },
        {
          id: 'tab-slept',
          kind: 'terminal',
          entityId: 'tab-slept',
          executionHostId: 'local',
          createdAt: 2,
          customTitle: 'Slept Shell',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_2 },
            panes: [
              {
                leafId: LEAF_2,
                ptyId: 'server-pty-2',
                terminalHandle: 'term_slept_2',
                status: 'sleeping'
              }
            ]
          }
        }
      ]
    }
    emitter.send?.({
      type: 'records',
      epoch: 'ep-reattach',
      seq: 2,
      workspaces: [diffLayout(emptyWs, unboundWs)]
    })
    expect(commits).toHaveLength(2)

    // Frame 3: bindings-only frame attaches terminalHandle to tab-live (must NOT fire structural onLayoutCommitted).
    const boundWs: PublishedWorkspaceLayout = {
      ...unboundWs,
      tabs: [
        {
          ...unboundWs.tabs[0]!,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [
              {
                leafId: LEAF_1,
                ptyId: 'server-pty-1',
                ptyGeneration: 4,
                terminalHandle: 'term_saved_1'
              }
            ]
          }
        },
        unboundWs.tabs[1]!
      ]
    }
    emitter.send?.({
      type: 'records',
      epoch: 'ep-reattach',
      seq: 3,
      workspaces: [diffLayout(unboundWs, boundWs)]
    })
    expect(commits).toHaveLength(2)

    manager.dispose()
    offCommit()
    detach?.()

    // Persisted disk file keeps terminalHandle for the live pane only, stripping server-local/transient fields.
    const persisted = JSON.parse(readFileSync(join(dir, REMOTE_SERVER_LAST_SEEN_FILE_NAME), 'utf8'))
    const savedTabs = persisted.servers[ENV_ID].workspaces[WS_REMOTE].tabs
    expect(savedTabs[0].terminal.panes[0]).toEqual({
      leafId: LEAF_1,
      terminalHandle: 'term_saved_1'
    })
    expect(savedTabs[1].terminal.panes[0]).toEqual({ leafId: LEAF_2 })

    // Offline restart before server reconnects: live tab restores remote-runtime:<envId>:term_saved_1, slept tab stays unbound.
    const offline = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    offline.partitions.initialize(dir)
    await offline.partitions.ready()
    const restored = offline.partitions.readLastSeenSession(HOST_ID)
    const liveTab = restored?.tabsByWorktree[WS_REMOTE]?.[0]
    const sleptTab = restored?.tabsByWorktree[WS_REMOTE]?.[1]
    const expectedPtyId = toRemoteRuntimePtyId('term_saved_1', ENV_ID)
    expect(liveTab?.ptyId).toBe(expectedPtyId)
    expect(restored?.terminalLayoutsByTabId?.[liveTab!.id]?.ptyIdsByLeafId).toEqual({
      [LEAF_1]: expectedPtyId
    })
    expect(sleptTab?.ptyId).toBeNull()
    expect(restored?.terminalLayoutsByTabId?.[sleptTab!.id]?.ptyIdsByLeafId).toEqual({})
    offline.dispose()
  })

  it('clears saved terminalHandle when a live pane transitions to sleeping or unbinds', async () => {
    const dir = makeTempDir()
    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.partitions.initialize(dir)
    await manager.partitions.ready()
    const emitter: { send: ((frame: unknown) => void) | null } = { send: null }
    const detach = manager.attachTransport({
      onStatusChanged: () => () => {},
      getInitialStatuses: () => [],
      getStatus: () => null,
      subscribeLayout: async (_envId, callbacks) => {
        emitter.send = (frame) =>
          callbacks.onResponse({
            id: 'sub',
            ok: true,
            result: frame,
            _meta: { runtimeId: 'rt-sleep' }
          })
        return {
          close: () => {
            emitter.send = null
          }
        }
      },
      applyLayout: async () => null
    })
    manager.handleStatus({
      environmentId: ENV_ID,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'rt-sleep',
        capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY],
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0
      }
    })

    const liveWs: PublishedWorkspaceLayout = {
      worktreeId: WS_REMOTE,
      groups: [{ id: 'g-1', tabIds: ['tab-1'] }],
      tabs: [
        {
          id: 'tab-1',
          kind: 'terminal',
          entityId: 'tab-1',
          executionHostId: 'local',
          createdAt: 1,
          customTitle: 'Shell',
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, ptyId: 'server-pty-1', terminalHandle: 'term_live_1' }]
          }
        }
      ],
      editorFiles: [],
      browserTabs: []
    }
    emitter.send?.({
      type: 'snapshot',
      epoch: 'ep-sleep',
      seq: 1,
      workspaces: [{ key: WS_REMOTE, layout: liveWs }]
    })
    manager.setHandoverSettled(ENV_ID, true)

    const sleptWs: PublishedWorkspaceLayout = {
      ...liveWs,
      tabs: [
        {
          ...liveWs.tabs[0]!,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, status: 'sleeping' }]
          }
        }
      ]
    }
    emitter.send?.({
      type: 'records',
      epoch: 'ep-sleep',
      seq: 2,
      workspaces: [diffLayout(liveWs, sleptWs)]
    })
    manager.dispose()
    detach?.()

    const offline = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    offline.partitions.initialize(dir)
    await offline.partitions.ready()
    const restored = offline.partitions.readLastSeenSession(HOST_ID)
    const tab = restored?.tabsByWorktree[WS_REMOTE]?.[0]
    expect(tab?.ptyId).toBeNull()
    expect(restored?.terminalLayoutsByTabId?.[tab!.id]?.ptyIdsByLeafId).toEqual({})
    offline.dispose()
  })
})
