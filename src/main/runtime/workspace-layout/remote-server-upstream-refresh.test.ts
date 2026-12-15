import { describe, expect, it } from 'vitest'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  RemoteServerLayoutManager,
  type RemoteLayoutUpstreamCallbacks,
  type RemoteServerLayoutTransport
} from './remote-server-layout-client'

const ENV = 'env-refresh-1'

function makeReadyStatus(): RuntimeHostStatusSnapshot {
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

describe('RemoteServerLayoutManager paired upstream refresh on resync', () => {
  it('refreshes a live but stalled upstream instead of replaying the stale cached snapshot when refresh is requested', async () => {
    const upstreams: {
      callbacks: RemoteLayoutUpstreamCallbacks
      closed: boolean
    }[] = []
    const status = makeReadyStatus()
    const transport: RemoteServerLayoutTransport = {
      getInitialStatuses: () => [status],
      getStatus: (id) => (id === ENV ? status : null),
      onStatusChanged: () => () => {},
      subscribeLayout: async (_envId, callbacks) => {
        const record = { callbacks, closed: false }
        upstreams.push(record)
        return {
          close: () => {
            record.closed = true
          }
        }
      },
      applyLayout: async () => null
    }

    const manager = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
    manager.attachTransport(transport)

    const firstFrames: WorkspaceLayoutStreamFrame[] = []
    const firstSub = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'win-sub-1',
      windowKey: 'main',
      emit: (frame) => firstFrames.push(frame)
    })

    await Promise.resolve()
    expect(upstreams).toHaveLength(1)
    upstreams[0].callbacks.onResponse({
      id: 'sub-1',
      ok: true,
      result: { type: 'snapshot', epoch: 'ep-1', seq: 5, workspaces: [] },
      _meta: { runtimeId: 'rt-1' }
    })
    expect(firstFrames).toHaveLength(1)
    expect(firstFrames[0]).toMatchObject({ type: 'snapshot', sourceSeq: 5 })

    // Upstream stays connected (live) but stalls before seq 6. Window resyncs with refresh: true.
    firstSub.unsubscribe()
    const refreshedFrames: WorkspaceLayoutStreamFrame[] = []
    const secondSub = manager.subscribeForWindow({
      environmentId: ENV,
      subscriptionId: 'win-sub-2',
      windowKey: 'main',
      emit: (frame) => refreshedFrames.push(frame),
      refresh: true
    })

    await Promise.resolve()
    // Must NOT immediately replay the stale seq 5 snapshot from cache; must reopen upstream.
    expect(refreshedFrames).toEqual([])
    expect(upstreams[0].closed).toBe(true)
    expect(upstreams).toHaveLength(2)

    // Fresh upstream delivers seq 6 snapshot -> window receives seq 6.
    upstreams[1].callbacks.onResponse({
      id: 'sub-2',
      ok: true,
      result: { type: 'snapshot', epoch: 'ep-1', seq: 6, workspaces: [] },
      _meta: { runtimeId: 'rt-1' }
    })
    expect(refreshedFrames).toHaveLength(1)
    expect(refreshedFrames[0]).toMatchObject({ type: 'snapshot', sourceSeq: 6 })

    secondSub.unsubscribe()
    manager.dispose()
  })
})
