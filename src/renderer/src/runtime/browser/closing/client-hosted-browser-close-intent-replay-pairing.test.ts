// Synthetic pairing-rotation coverage for client-hosted close-intent replay.
// Drives the real desktop create path and the real replay entry points with a synthetic
// RPC transport and store. No real client, runtime, or host is contacted.
import { expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  getRuntimeEnvironmentRevision,
  replaceRuntimeEnvironmentRevisions
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { storeState } from '../creation/web-runtime-browser-creation-test-harness'
import {
  H,
  captureProvisional,
  installRpc,
  lastProvisional,
  tabCloseCalls,
  tabClosePages,
  wrapRuntimeEnvironmentCall
} from '../creation/web-runtime-browser-creation-test-harness-transport'
import {
  adoptInto,
  removeAdoptedRowForRemote
} from '../creation/web-runtime-browser-creation-test-harness-rows'
import { createWebRuntimeSessionBrowserTabOnHost } from '../creation/web-runtime-browser-creation'
import { useAppStore } from '@/store/index'

const { applyRuntimeHostStatusSnapshot } =
  await import('@/store/slices/runtime-status/runtime-status-snapshot')
const { followWorkspaceSleep } =
  await import('@/components/sidebar/workspace-actions/sleep/workspace-sleep-follower')
const { replayClientHostedBrowserCloseIntents } =
  await import('./client-hosted-browser-close-intent-replay')

async function sleepWorkspace(keepBrowserTabs: boolean): Promise<void> {
  followWorkspaceSleep({ worktreeId: 'wt-1', phase: 'started' }, { keepBrowserTabs })
  await followWorkspaceSleep({
    worktreeId: 'wt-1',
    phase: 'ended',
    slept: true,
    stoppedPtyIds: null,
    records: null
  })
}

function pairingGuardRejection(method: string): unknown {
  return {
    id: method,
    ok: false,
    error: {
      code: 'runtime_environment_changed',
      message: 'Runtime environment pairing changed; refresh and try again'
    }
  }
}

function publishReady(sequence: number, pairingRevision: number): void {
  storeState().runtimeStatusByEnvironmentId.delete('env-1')
  applyRuntimeHostStatusSnapshot(
    {
      environmentId: 'env-1',
      pairingRevision,
      sequence,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      }
    },
    useAppStore.getState,
    (entry) => storeState().setRuntimeEnvironmentStatus('env-1', entry)
  )
}

function rePair(
  pairingRevision: number,
  continuity:
    | { retired: string[] }
    | { sameHost: { id: string; fromRevision: number; toRevision: number }[] }
): void {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision }], {
    retired: 'retired' in continuity ? continuity.retired : [],
    sameHost: 'sameHost' in continuity ? continuity.sameHost : []
  })
  useAppStore.setState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-1', pairingRevision })]
  })
}

it('re-pair to a different host while a create close is pending sends zero closes', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
  try {
    const tabClosePins: (number | undefined)[] = []
    const createEntered = Promise.withResolvers<void>()
    const createReply = Promise.withResolvers<unknown>()
    installRpc(async (args) => {
      if (args.method === 'browser.tabCreate') {
        captureProvisional(args)
        createEntered.resolve()
        return createReply.promise
      }
      if (args.method === 'browser.tabClose') {
        const expected =
          typeof args.expectedEnvironmentPairingRevision === 'number'
            ? args.expectedEnvironmentPairingRevision
            : undefined
        tabClosePins.push(expected)
        // The main-side revision guard rejects the stale rev 1 pin at receipt time.
        if (expected !== undefined && expected !== getRuntimeEnvironmentRevision('env-1')) {
          return pairingGuardRejection(args.method)
        }
        if (args.params.page) {
          removeAdoptedRowForRemote(args.params.page)
        }
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    }, 'client')
    H.refreshImpl = async () => {
      if (tabCloseCalls().length > 0) {
        return
      }
      adoptInto({
        provisionalPageId: lastProvisional(),
        remotePageId: 'adopted',
        placement: {
          kind: 'client',
          browserHostClientId: 'client-1',
          browserHostGeneration: 1,
          pageHostGeneration: 1
        }
      })
      await sleepWorkspace(false)
      // A different host pairs while the create is still pending.
      rePair(2, { retired: ['env-1'] })
    }
    const failures: { stage: string; code: string | null }[] = []
    const create = createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: 'wt-1',
        placementPreference: 'client',
        focusOnCreate: false,
        selectWorktree: false,
        onFailure: (info) => failures.push(info)
      },
      'env-1'
    ).catch((error: unknown) => error)
    await createEntered.promise
    createReply.resolve({ ok: true, result: { browserPageId: 'adopted' } })
    const result = await create
    expect(result).toEqual(
      new Error('The paired runtime could not recover the failed browser creation.')
    )
    expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
    // The rev 1 cleanup was rejected by the guard and recorded nothing.
    expect(tabClosePages()).toEqual(['adopted'])
    expect(tabClosePins).toEqual([1])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
    publishReady(1, 2)
    // Ready applies synchronously with empty intents, so no close can follow.
    expect(tabClosePages()).toEqual(['adopted'])
    expect(tabClosePins).toEqual([1])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('same-host rotation with a late unavailable close replays exactly once', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
  try {
    const tabClosePins: (number | undefined)[] = []
    const createEntered = Promise.withResolvers<void>()
    const createReply = Promise.withResolvers<unknown>()
    const closeEntered = Promise.withResolvers<void>()
    const closeReply = Promise.withResolvers<unknown>()
    installRpc(async (args) => {
      if (args.method === 'browser.tabCreate') {
        captureProvisional(args)
        createEntered.resolve()
        return createReply.promise
      }
      if (args.method === 'browser.tabClose') {
        const expected =
          typeof args.expectedEnvironmentPairingRevision === 'number'
            ? args.expectedEnvironmentPairingRevision
            : undefined
        tabClosePins.push(expected)
        if (expected !== undefined && expected !== getRuntimeEnvironmentRevision('env-1')) {
          return pairingGuardRejection(args.method)
        }
        if (tabCloseCalls().length === 1) {
          closeEntered.resolve()
          return closeReply.promise
        }
        if (args.params.page) {
          removeAdoptedRowForRemote(args.params.page)
        }
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    }, 'client')
    H.refreshImpl = async () => {
      if (tabCloseCalls().length > 0) {
        return
      }
      adoptInto({
        provisionalPageId: lastProvisional(),
        remotePageId: 'adopted',
        placement: {
          kind: 'client',
          browserHostClientId: 'client-1',
          browserHostGeneration: 1,
          pageHostGeneration: 1
        }
      })
      await sleepWorkspace(false)
    }
    const failures: { stage: string; code: string | null }[] = []
    const create = createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: 'wt-1',
        placementPreference: 'client',
        focusOnCreate: false,
        selectWorktree: false,
        onFailure: (info) => failures.push(info)
      },
      'env-1'
    ).catch((error: unknown) => error)
    await createEntered.promise
    createReply.resolve({ ok: true, result: { browserPageId: 'adopted' } })
    await closeEntered.promise
    // The same host re-pairs while the rev 1 close is in flight; the late failure is kept.
    rePair(2, { sameHost: [{ id: 'env-1', fromRevision: 1, toRevision: 2 }] })
    closeReply.resolve({
      id: 'close',
      ok: false,
      error: { code: 'runtime_unavailable', message: 'runtime_unavailable' }
    })
    const result = await create
    expect(result).toEqual(
      new Error('The paired runtime could not recover the failed browser creation.')
    )
    expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
    expect(tabClosePages()).toEqual(['adopted'])
    expect(tabClosePins).toEqual([1])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      'env-1': [
        {
          worktreeId: 'wt-1',
          browserPageId: 'adopted',
          pairingRevision: 1,
          closedAt: expect.any(Number)
        }
      ]
    })
    publishReady(1, 2)
    // Exactly one correct replay, pinned to the current pairing revision.
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['adopted', 'adopted']))
    expect(tabClosePins).toEqual([1, 2])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
    )
    publishReady(2, 2)
    // The wait above observed the drain clear the intents, so ready adds nothing.
    expect(tabClosePages()).toEqual(['adopted', 'adopted'])
    expect(tabClosePins).toEqual([1, 2])
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a replay that loses contact during the probe sends zero until eligible again', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
  let restoreProbeTransport: (() => void) | undefined
  try {
    const tabClosePins: (number | undefined)[] = []
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        const expected =
          typeof args.expectedEnvironmentPairingRevision === 'number'
            ? args.expectedEnvironmentPairingRevision
            : undefined
        tabClosePins.push(expected)
        if (args.params.page) {
          removeAdoptedRowForRemote(args.params.page)
        }
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    }, 'client')
    // Hold the compatibility probe open so contact can drop before dispatch.
    const probeGate = Promise.withResolvers<void>()
    let probeWaiting = false
    restoreProbeTransport = wrapRuntimeEnvironmentCall(async (transport, args) => {
      if (args.method === 'status.get') {
        probeWaiting = true
        await probeGate.promise
      }
      return transport(args)
    })
    storeState().recordClientHostedBrowserCloseIntents([
      { environmentId: 'env-1', worktreeId: 'wt-1', browserPageId: 'closed-1', pairingRevision: 1 }
    ])
    storeState().runtimeStatusByEnvironmentId.set('env-1', {
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      checkedAt: 1
    })
    replayClientHostedBrowserCloseIntents('env-1', useAppStore.getState)
    await vi.waitFor(() => expect(probeWaiting).toBe(true))
    storeState().runtimeStatusByEnvironmentId.delete('env-1')
    probeGate.resolve()
    // The drain after the gate is promise-only, so one macrotask observes it settled.
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Contact dropped mid-probe: the intent is kept and nothing is sent.
    expect(tabCloseCalls()).toEqual([])
    expect(tabClosePins).toEqual([])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({
      'env-1': [
        {
          worktreeId: 'wt-1',
          browserPageId: 'closed-1',
          pairingRevision: 1,
          closedAt: expect.any(Number)
        }
      ]
    })
    storeState().runtimeStatusByEnvironmentId.set('env-1', {
      status: {
        runtimeId: 'runtime-1',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      checkedAt: 1
    })
    replayClientHostedBrowserCloseIntents('env-1', useAppStore.getState)
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['closed-1']))
    expect(tabClosePins).toEqual([1])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
    )
  } finally {
    restoreProbeTransport?.()
    replaceRuntimeEnvironmentRevisions([])
  }
})
