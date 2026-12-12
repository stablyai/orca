import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RemoteLayoutSnapshotPersistence } from '../../remote-layout-snapshot/remote-layout-snapshot-persistence'
import { recordRemoteLayoutFrame } from '../../remote-layout-snapshot/remote-layout-snapshot-recorder'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the persistence reads only `state`; the save paths stay idle because every frame here is a `later` write.
  const runtime = { state: {}, dirtyProfileStateDomains: new Set<string>() } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduling is only touched by `now` saves, which these tests never trigger.
  return new RemoteLayoutSnapshotPersistence(runtime, {} as never)
}

function pairedRuntime(layouts: RemoteLayoutSnapshotPersistence, hostId: () => string) {
  return {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'wt',
      path: '/p',
      branch: '',
      displayName: 'wt',
      executionHostId: hostId()
    }),
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    listAgentTasksByPaneKey: () => ({}),
    mobileSessionTabsByWorktree: new Map(),
    readRemoteLayoutWorkspace: (environmentId: string, worktreeId: string) =>
      layouts.getRemoteLayoutSnapshotWorkspace(environmentId, worktreeId)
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
        onWorkspaceTabsChanged: (listener) =>
          layouts.onRemoteLayoutSnapshotChanged((environmentId, worktreeId) =>
            listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId })
          )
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
    const layouts = remoteLayouts()
    recordRemoteLayoutFrame(layouts, ENV, 'session.tabs.subscribeAll', snapshotFrame('paired tab'))
    let focusedHost = 'local'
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
        mobileSessionTabsByWorktree: local,
        // Focus moves to the paired server while terminals are being listed.
        listTerminals: async () => {
          focusedHost = REMOTE_HOST
          return { terminals: [] }
        }
      },
      () => []
    )

    const { change } = await readPluginWorkspaceChange(delegate)

    expect(change.context?.tabs?.map((tab) => tab.id)).toEqual(['local-tab'])
  })
})
