import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { RemoteLayoutSnapshotPersistence } from '../../remote-layout-snapshot/remote-layout-snapshot-persistence'
import { recordRemoteLayoutFrame } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import { WorkspaceTabObservers } from '../../runtime/session-tabs/publication/workspace-tab-observers'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  pluginRuntimeDelegate,
  readPluginWorkspaceChange,
  watchPluginWorkspaceContext
} from './plugin-runtime-binding'

afterEach(() => vi.useRealTimers())

const ENV = 'env-1'
const REMOTE_HOST = toRuntimeExecutionHostId(ENV)

function snapshotFrame(title: string): RuntimeRpcResponse<unknown> {
  const result: RuntimeMobileSessionTabsResult & { type: 'updated' } = {
    type: 'updated',
    worktree: 'wt',
    publicationEpoch: 'e',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: [
      {
        type: 'terminal',
        id: 'a',
        title,
        parentTabId: 'p',
        leafId: 'l',
        isActive: false,
        status: 'ready',
        terminal: 'term_a'
      }
    ]
  }
  return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
}

function remoteLayouts(): RemoteLayoutSnapshotPersistence {
  const dirtyDomains = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the persistence reads only `state`, `admission`, and `changes`.
  const runtime = {
    state: {},
    admission: { isFinalizing: false, writesFrozen: false, isClosed: false },
    changes: {
      dirtyDomains,
      markDomains: (...domains: string[]) => {
        for (const domain of domains) {
          dirtyDomains.add(domain)
        }
      },
      recordEdit: () => {}
    }
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `scheduleSave` is touched by coalesced saves.
  return new RemoteLayoutSnapshotPersistence(runtime, { scheduleSave: () => {} } as never)
}

function pairedRuntime(layouts: RemoteLayoutSnapshotPersistence, hostId: () => ExecutionHostId) {
  return {
    parts: {
      workers: {
        resolveActiveWorktreeContext: async () => ({
          worktreeId: 'wt',
          path: '/p',
          branch: '',
          displayName: 'wt',
          executionHostId: hostId()
        })
      },
      crew: {
        listAgentTasksByPaneKey: () => ({})
      },
      queries: { listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false }) },
      input: { sendTerminal: async () => ({ handle: 'term_a', accepted: false, bytesWritten: 0 }) },
      tabs: {
        mobileSessionTabsByWorktree: new Map(),
        readRemoteLayoutWorkspace: (environmentId: string, worktreeId: string) =>
          layouts.getRemoteLayoutSnapshotWorkspace(environmentId, worktreeId)
      }
    },
    dispatchPluginNotification: async () => ({ delivered: false }),
    requireStore: () => ({ getSettings: () => ({}) })
  }
}

describe('workspace.changed tabs', () => {
  it('emits for a paired server title-only change, and sets no timer without a subscriber', async () => {
    vi.useFakeTimers()
    const layouts = remoteLayouts()
    const runtime = pairedRuntime(layouts, () => REMOTE_HOST)
    const delegate = pluginRuntimeDelegate(
      {
        ...runtime,
        parts: {
          ...runtime.parts,
          tabs: {
            ...runtime.parts.tabs,
            onWorkspaceTabsChanged: (listener) =>
              layouts.onRemoteLayoutSnapshotChanged((environmentId, worktreeId) =>
                listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId })
              )
          }
        }
      },
      () => []
    )
    const emitted: unknown[] = []
    let wanted = false
    watchPluginWorkspaceContext({
      delegate,
      events: { emitEvent: (_event, payload) => emitted.push(payload), wantsEvent: () => wanted },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      delayMs: 10
    })
    const settle = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(20)
    }
    const record = (title: string): void =>
      recordRemoteLayoutFrame(layouts, ENV, 'session.tabs.subscribeAll', snapshotFrame(title))

    // The first frame adds the layout, which the store coalesces into a save timer of its own.
    record('one')
    const storeTimers = vi.getTimerCount()
    record('uno')
    expect(vi.getTimerCount()).toBe(storeTimers)

    wanted = true
    record('two')
    await settle()
    // A same-structure title change is recorded as a `later` write: it saves nothing.
    record('three')
    await settle()

    const titles = emitted.map((payload) => JSON.stringify(payload).match(/"title":"(\w+)"/)?.[1])
    expect(titles).toEqual(['two', 'three'])
  })

  it('reads tabs for the host the context resolved on, not the host focused afterwards', async () => {
    vi.useFakeTimers()
    const layouts = remoteLayouts()
    recordRemoteLayoutFrame(layouts, ENV, 'session.tabs.subscribeAll', snapshotFrame('paired tab'))
    let focusedHost: ExecutionHostId = 'local'
    const runtime = pairedRuntime(layouts, () => focusedHost)
    const local = new Map([
      [
        'wt',
        {
          tabs: [
            {
              type: 'terminal' as const,
              id: 'local-tab',
              title: 'Local',
              parentTabId: 'p0',
              leafId: 'l0',
              isActive: false
            }
          ]
        }
      ]
    ])
    const delegate = pluginRuntimeDelegate(
      {
        ...runtime,
        parts: {
          ...runtime.parts,
          tabs: { ...runtime.parts.tabs, mobileSessionTabsByWorktree: local },
          queries: {
            // Focus moves to the paired server while terminals are being listed.
            listTerminals: async () => {
              focusedHost = REMOTE_HOST
              return { terminals: [], totalCount: 0, truncated: false }
            }
          }
        }
      },
      () => []
    )

    const { change } = await readPluginWorkspaceChange(delegate)

    expect(change.context?.tabs?.map((tab) => tab.id)).toEqual(['local-tab'])
  })

  it('keeps notifying the newest focus after a slower read of an earlier one finishes late', async () => {
    vi.useFakeTimers()
    const context = (id: string) => ({
      worktreeId: id,
      path: '/p',
      branch: '',
      displayName: id,
      executionHostId: 'local' as const
    })
    let releaseA = (): void => {}
    const slowA = new Promise<ReturnType<typeof context>>((resolve) => {
      releaseA = () => resolve(context('A'))
    })
    const reads = [
      () => slowA,
      ...Array.from({ length: 3 }, () => () => Promise.resolve(context('B')))
    ]
    let bTitle = 'b1'
    let notifyTabs: (change: {
      executionHostId: string
      worktreeId: string | null
    }) => void = () => {}
    const delegate = pluginRuntimeDelegate(
      {
        parts: {
          workers: {
            resolveActiveWorktreeContext: () => {
              const read = reads.shift()
              if (!read) {
                throw new Error('unexpected read')
              }
              return read()
            }
          },
          crew: {
            listAgentTasksByPaneKey: () => ({})
          },
          queries: {
            listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false })
          },
          input: {
            sendTerminal: async () => ({ handle: 'term_a', accepted: false, bytesWritten: 0 })
          },
          tabs: {
            mobileSessionTabsByWorktree: {
              get: () => ({
                tabs: [
                  {
                    type: 'terminal',
                    id: 't',
                    title: bTitle,
                    parentTabId: 'p',
                    leafId: 'l',
                    isActive: false
                  }
                ]
              })
            },
            readRemoteLayoutWorkspace: () => undefined,
            onWorkspaceTabsChanged: (listener) => {
              notifyTabs = listener
              return () => {}
            }
          }
        },
        dispatchPluginNotification: async () => ({ delivered: false }),
        requireStore: () => ({ getSettings: () => ({}) })
      },
      () => []
    )
    const emitted: unknown[] = []
    watchPluginWorkspaceContext({
      delegate,
      events: { emitEvent: (_event, payload) => emitted.push(payload), wantsEvent: () => true },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      delayMs: 10
    })
    const settle = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(20)
    }

    notifyTabs({ executionHostId: 'local', worktreeId: null })
    await settle()
    notifyTabs({ executionHostId: 'local', worktreeId: null })
    await settle()
    bTitle = 'b2'
    notifyTabs({ executionHostId: 'local', worktreeId: 'B' })
    await settle()
    releaseA()
    await settle()
    bTitle = 'b3'
    notifyTabs({ executionHostId: 'local', worktreeId: 'B' })
    await settle()

    const seen = emitted.map((payload) => {
      const match = JSON.stringify(payload).match(/"displayName":"(\w+)".*"title":"(\w+)"/)
      return `${match?.[1]}:${match?.[2]}`
    })
    expect(seen).toEqual(['B:b1', 'B:b2', 'B:b3'])
  })

  it('prefers live pure-client remote layouts over frozen legacy snapshots and emits on layout commit', async () => {
    vi.useFakeTimers()
    const layouts = remoteLayouts()
    // Pre-upgrade frozen snapshot that would otherwise leak stale tabs.
    recordRemoteLayoutFrame(layouts, ENV, 'session.tabs.subscribeAll', snapshotFrame('stale'))

    const ORCA_A = '7c893b01-4796-498e-8397-8a75216a32f5'
    const ORCA_B = 'd2271ccc-7a96-4222-8f8b-9cefe0d7609a'
    let liveLayout: PublishedWorkspaceLayout | undefined = {
      worktreeId: 'wt',
      groups: [{ id: 'g1', tabIds: ['c-a', 'c-b'] }],
      tabs: [
        {
          id: 'c-a',
          kind: 'agent-session',
          entityId: ORCA_A,
          executionHostId: 'local',
          createdAt: 1,
          customTitle: 'First',
          color: null
        },
        {
          id: 'c-b',
          kind: 'agent-session',
          entityId: ORCA_B,
          executionHostId: 'local',
          createdAt: 2,
          customTitle: 'Second',
          color: null
        }
      ],
      editorFiles: [],
      browserTabs: []
    }
    const staleLastSeen = liveLayout
    const commitListeners = new Set<(envId: string) => void>()
    const observers = new WorkspaceTabObservers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observers reads only `parts.remoteLayoutSnapshots`.
      () => ({ parts: { remoteLayoutSnapshots: layouts } }) as never,
      () => ({
        isPureClientOrFrozen: (envId: string) => envId === ENV,
        cacheFor: (envId: string) =>
          envId === ENV
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observers reads only `hadLiveSnapshot` and `get`.
              ({
                hadLiveSnapshot: true,
                get: (wt: string) => (wt === 'wt' ? liveLayout : undefined)
              } as never)
            : undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observers reads only `readLastSeenWorkspace`.
        partitions: {
          // Stale last-seen entry must not resurrect a workspace deleted from a live cache.
          readLastSeenWorkspace: () => staleLastSeen
        } as never,
        onLayoutCommitted: (listener: (envId: string) => void) => {
          commitListeners.add(listener)
          return () => void commitListeners.delete(listener)
        }
      })
    )

    // Frozen legacy snapshot is suppressed even when live cache has no entry for the workspace.
    expect(observers.readRemoteLayoutWorkspace(ENV, 'wt')).toBeUndefined()

    const base = pairedRuntime(layouts, () => REMOTE_HOST)
    const delegate = pluginRuntimeDelegate(
      {
        ...base,
        parts: {
          ...base.parts,
          tabs: {
            mobileSessionTabsByWorktree: new Map(),
            readRemoteLayoutWorkspace: (envId, wt) =>
              observers.readRemoteLayoutWorkspace(envId, wt),
            readRemotePublishedLayout: (envId, wt) =>
              observers.readRemotePublishedLayout(envId, wt),
            onWorkspaceTabsChanged: (listener) => observers.subscribe(listener)
          }
        }
      },
      () => []
    )

    const emitted: unknown[] = []
    watchPluginWorkspaceContext({
      delegate,
      events: {
        emitEvent: (_event, payload) => emitted.push(payload),
        wantsEvent: () => true
      },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      delayMs: 10
    })

    for (const listener of commitListeners) {
      listener(ENV)
    }
    await vi.advanceTimersByTimeAsync(20)
    expect(JSON.stringify(emitted.at(-1))).toContain(`"${ORCA_A}"`)
    expect(JSON.stringify(emitted.at(-1)).indexOf(ORCA_A)).toBeLessThan(
      JSON.stringify(emitted.at(-1)).indexOf(ORCA_B)
    )

    // Reorder tabs on the pure-client paired server and emit layout commit.
    liveLayout = { ...liveLayout, groups: [{ id: 'g1', tabIds: ['c-b', 'c-a'] }] }
    for (const listener of commitListeners) {
      listener(ENV)
    }
    await vi.advanceTimersByTimeAsync(20)
    expect(JSON.stringify(emitted.at(-1)).indexOf(ORCA_B)).toBeLessThan(
      JSON.stringify(emitted.at(-1)).indexOf(ORCA_A)
    )

    // Workspace removed on pure-client server -> no fallback to stale legacy snapshot.
    liveLayout = undefined
    const afterDelete = await readPluginWorkspaceChange(delegate)
    expect(afterDelete.change.context?.tabs).toBeUndefined()
  })

  it('ignores a read of an earlier focus that outlives its last subscriber', async () => {
    vi.useFakeTimers()
    const runtime = pairedRuntime(remoteLayouts(), () => 'local')
    const context = (id: string) => ({ worktreeId: id, path: '/p', branch: '', displayName: id })
    let releaseA = (): void => {}
    const slowA = new Promise<ReturnType<typeof context>>((resolve) => {
      releaseA = () => resolve(context('A'))
    })
    let read = (): Promise<ReturnType<typeof context>> => slowA
    let notifyTabs: (change: {
      executionHostId: string
      worktreeId: string | null
    }) => void = () => {}
    const delegate = pluginRuntimeDelegate(
      {
        ...runtime,
        parts: {
          ...runtime.parts,
          workers: { resolveActiveWorktreeContext: () => read() },
          tabs: {
            ...runtime.parts.tabs,
            onWorkspaceTabsChanged: (listener) => {
              notifyTabs = listener
              return () => {}
            }
          }
        }
      },
      () => []
    )
    const emitted: string[] = []
    let wanted = true
    watchPluginWorkspaceContext({
      delegate,
      events: {
        emitEvent: (_event, payload) =>
          emitted.push(JSON.stringify(payload).match(/"displayName":"(\w+)"/)?.[1] ?? ''),
        wantsEvent: () => wanted
      },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      delayMs: 10
    })

    notifyTabs({ executionHostId: 'local', worktreeId: null })
    await vi.advanceTimersByTimeAsync(20)
    wanted = false
    read = () => Promise.resolve(context('B'))
    notifyTabs({ executionHostId: 'local', worktreeId: 'B' })
    wanted = true
    releaseA()
    await vi.advanceTimersByTimeAsync(20)
    notifyTabs({ executionHostId: 'local', worktreeId: 'B' })
    await vi.advanceTimersByTimeAsync(20)

    expect(emitted).toEqual(['B'])
  })
})
