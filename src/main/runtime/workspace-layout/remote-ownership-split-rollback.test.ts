import { describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { toWebTerminalSurfaceTabId } from '../../../shared/workspace-layout/terminal-surface-id'
import {
  RemoteServerLayoutManager,
  type RemoteLayoutUpstreamCallbacks,
  type RemoteServerLayoutTransport
} from './remote-server-layout-client'

const ENV = 'env-remote-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function statusSnapshot(): RuntimeHostStatusSnapshot {
  return {
    environmentId: ENV,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
    }
  }
}

function initialLayout(): PublishedWorkspaceLayout {
  return {
    worktreeId: WS_A,
    groups: [{ id: 'g-1', tabIds: ['tab-1', 'tab-2'] }],
    tabs: [
      {
        id: 'tab-1',
        kind: 'terminal',
        entityId: 'tab-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: 'One',
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_1 }, panes: [{ leafId: LEAF_1 }] }
      },
      {
        id: 'tab-2',
        kind: 'terminal',
        entityId: 'tab-2',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: 'Two',
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_2 }, panes: [{ leafId: LEAF_2 }] }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

function splitLayout(newGroupId: string): PublishedWorkspaceLayout {
  const base = initialLayout()
  return {
    ...base,
    groups: [
      { id: 'g-1', tabIds: ['tab-1'] },
      { id: newGroupId, tabIds: ['tab-2'] }
    ]
  }
}

const LEAF_3 = '33333333-3333-4333-8333-333333333333'

function crossGroupLayout(): PublishedWorkspaceLayout {
  const base = initialLayout()
  return {
    ...base,
    groups: [
      { id: 'g-1', tabIds: ['tab-1', 'tab-2'] },
      { id: 'g-2', tabIds: ['tab-3'] }
    ],
    tabs: [
      ...base.tabs,
      {
        id: 'tab-3',
        kind: 'terminal',
        entityId: 'tab-3',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: 'Three',
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_3 }, panes: [{ leafId: LEAF_3 }] }
      }
    ]
  }
}

function makeHarness(
  applyLayout: RemoteServerLayoutTransport['applyLayout'],
  layout: PublishedWorkspaceLayout = initialLayout()
) {
  const upstreamOpens: RemoteLayoutUpstreamCallbacks[] = []
  const transport: RemoteServerLayoutTransport = {
    getInitialStatuses: () => [statusSnapshot()],
    getStatus: (id) => (id === ENV ? statusSnapshot() : null),
    onStatusChanged: () => () => {},
    subscribeLayout: async (_envId, callbacks) => {
      upstreamOpens.push(callbacks)
      return { close: () => {} }
    },
    applyLayout
  }
  const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  const detach = manager.attachTransport(transport)
  upstreamOpens[0]!.onResponse({
    id: 'sub',
    ok: true,
    result: {
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS_A, layout }]
    },
    _meta: { runtimeId: 'rt-1' }
  })
  return {
    manager,
    upstream: upstreamOpens[0]!,
    cleanup: () => {
      detach()
      manager.dispose()
    }
  }
}

const SPLIT_COMMAND = {
  type: 'splitGroup' as const,
  workspace: WS_A,
  tabId: toWebTerminalSurfaceTabId('tab-2'),
  besideGroupId: 'g-1',
  direction: 'right' as const
}

describe('applyRemoteOwnershipCommand splitGroup rollback (#71016)', () => {
  it('issues a durable moveTabs rollback when upstream closes during waitForSeq', async () => {
    const sent: { command: unknown; opts: unknown }[] = []
    const commitSpy = vi.fn(() => true)
    const harness = makeHarness(async (_envId, command, opts) => {
      sent.push({ command, opts })
      return { ok: true, result: { groupId: 'g-3' }, frameSeq: 3 }
    })
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        SPLIT_COMMAND,
        commitSpy
      )
      await Promise.resolve()
      harness.upstream.onClose()
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(commitSpy).not.toHaveBeenCalled()
      expect(sent.at(-1)).toEqual({
        command: {
          type: 'moveTabs',
          workspace: WS_A,
          toGroupId: 'g-1',
          moves: [{ tabId: 'tab-2', index: 1, afterTabId: 'tab-1' }]
        },
        opts: { durable: true }
      })
    } finally {
      harness.cleanup()
    }
  })

  it('issues a durable moveTabs rollback when commit() vetoes after waitForSeq resolves', async () => {
    const sent: { command: unknown; opts: unknown }[] = []
    const harness = makeHarness(async (_envId, command, opts) => {
      sent.push({ command, opts })
      return { ok: true, result: { groupId: 'g-4' }, frameSeq: 2 }
    })
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        SPLIT_COMMAND,
        () => false
      )
      await Promise.resolve()
      harness.upstream.onResponse({
        id: 'sub',
        ok: true,
        result: {
          type: 'records',
          epoch: 'ep-1',
          seq: 2,
          workspaces: [{ key: WS_A, change: 'layout', layout: splitLayout('g-4') }]
        },
        _meta: { runtimeId: 'rt-1' }
      })
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(sent.at(-1)).toEqual({
        command: {
          type: 'moveTabs',
          workspace: WS_A,
          toGroupId: 'g-1',
          moves: [{ tabId: 'tab-2', index: 1, afterTabId: 'tab-1' }]
        },
        opts: { durable: true }
      })
    } finally {
      harness.cleanup()
    }
  })

  it('swallows a transport error during rollback and returns group_set_changed', async () => {
    let calls = 0
    const harness = makeHarness(async () => {
      calls += 1
      if (calls === 1) {
        return { ok: true, result: { groupId: 'g-5' }, frameSeq: 3 }
      }
      throw new Error('upstream closed')
    })
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        SPLIT_COMMAND,
        () => true
      )
      await Promise.resolve()
      harness.upstream.onClose()
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(calls).toBe(2)
    } finally {
      harness.cleanup()
    }
  })

  it('rolls back a cross-group split-edge drop to the tab source group instead of besideGroupId', async () => {
    const sent: { command: unknown; opts: unknown }[] = []
    const harness = makeHarness(async (_envId, command, opts) => {
      sent.push({ command, opts })
      return { ok: true, result: { groupId: 'g-6' }, frameSeq: 3 }
    }, crossGroupLayout())
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        { ...SPLIT_COMMAND, besideGroupId: 'g-2' },
        () => true
      )
      await Promise.resolve()
      harness.upstream.onClose()
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(sent.at(-1)).toEqual({
        command: {
          type: 'moveTabs',
          workspace: WS_A,
          toGroupId: 'g-1',
          moves: [{ tabId: 'tab-2', index: 1, afterTabId: 'tab-1' }]
        },
        opts: { durable: true }
      })
    } finally {
      harness.cleanup()
    }
  })

  it('skips rollback on commit() veto when another client already moved the tab out of createdGroupId', async () => {
    let calls = 0
    const harness = makeHarness(async () => {
      calls += 1
      return { ok: true, result: { groupId: 'g-4' }, frameSeq: 2 }
    }, crossGroupLayout())
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        SPLIT_COMMAND,
        () => false
      )
      await Promise.resolve()
      const base = crossGroupLayout()
      harness.upstream.onResponse({
        id: 'sub',
        ok: true,
        result: {
          type: 'records',
          epoch: 'ep-1',
          seq: 2,
          workspaces: [
            {
              key: WS_A,
              change: 'layout',
              layout: {
                ...base,
                groups: [
                  { id: 'g-1', tabIds: ['tab-1'] },
                  { id: 'g-2', tabIds: ['tab-3', 'tab-2'] },
                  { id: 'g-4', tabIds: [] }
                ]
              }
            }
          ]
        },
        _meta: { runtimeId: 'rt-1' }
      })
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(calls).toBe(1)
    } finally {
      harness.cleanup()
    }
  })

  it('captures rollback index and afterTabId in raw server tab order when unknown tab kinds precede the tab', async () => {
    const base = initialLayout()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests forward-compatibility with unknown future server tab kinds filtered out of desktopLayout.
    const unknownTab = {
      id: 'future-1',
      kind: 'future-widget',
      entityId: 'future-1',
      executionHostId: 'local',
      createdAt: 1,
      customTitle: 'Future',
      color: null
    } as unknown as PublishedWorkspaceLayout['tabs'][number]
    const layoutWithUnknown: PublishedWorkspaceLayout = {
      ...base,
      groups: [{ id: 'g-1', tabIds: ['future-1', 'tab-1', 'tab-2'] }],
      tabs: [unknownTab, ...base.tabs]
    }
    const sent: { command: unknown; opts: unknown }[] = []
    const harness = makeHarness(async (_envId, command, opts) => {
      sent.push({ command, opts })
      return { ok: true, result: { groupId: 'g-7' }, frameSeq: 3 }
    }, layoutWithUnknown)
    try {
      const replyPromise = harness.manager.applyInCommit(
        workspaceIdentityOf(HOST_ID, WS_A),
        SPLIT_COMMAND,
        () => true
      )
      await Promise.resolve()
      harness.upstream.onClose()
      expect(await replyPromise).toEqual({ ok: false, code: 'group_set_changed' })
      expect(sent.at(-1)).toEqual({
        command: {
          type: 'moveTabs',
          workspace: WS_A,
          toGroupId: 'g-1',
          moves: [{ tabId: 'tab-2', index: 2, afterTabId: 'tab-1' }]
        },
        opts: { durable: true }
      })
    } finally {
      harness.cleanup()
    }
  })
})
