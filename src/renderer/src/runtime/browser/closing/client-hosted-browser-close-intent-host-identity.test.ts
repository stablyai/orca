// Synthetic production-path coverage for host-identity close-intent replay.
// Catalog/status/replay/X go through the public synthetic entry points with
// synthetic transports and stores. No real client, runtime, or host is used.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  classifyPeerReplacements,
  replacedRuntimeEnvironmentIds
} from '@/store/slices/runtime-status/runtime-environment-peer-replacement'
import { storeState } from '../creation/web-runtime-browser-creation-test-harness'
import {
  installRpc,
  tabCloseCalls,
  tabClosePages,
  wrapRuntimeEnvironmentCall
} from '../creation/web-runtime-browser-creation-test-harness-transport'
import {
  makeWorkspaceRow,
  removeAdoptedRowForRemote,
  type CatalogRow
} from '../creation/web-runtime-browser-creation-test-harness-rows'
import { useAppStore } from '@/store/index'

/** Fresh by construction (2100-01-01): the holds under test are about identity evidence, not age culling. */
const FRESH_CLOSED_AT = 4102444800000

const { applyRuntimeHostStatusSnapshot } =
  await import('@/store/slices/runtime-status/runtime-status-snapshot')
const {
  reconcileClientHostedBrowserCloseIntentsWithCatalog,
  replayClientHostedBrowserCloseIntents,
  resetClientHostedBrowserCloseReplayForTests
} = await import('./client-hosted-browser-close-intent-replay')

vi.mock('../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab: vi.fn(async () => 'applied' as const)
}))

import { closeWebRuntimeSessionTab } from '../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { closeBrowserWorkspaceTabOnHosts } from './browser-workspace-tab-close'
import { clientHostedBrowserCloseIntentSchema } from '../../../../../shared/workspace-session/client-hosted-browser-close-intent'

const mockedSessionTabClose = vi.mocked(closeWebRuntimeSessionTab)

function setCatalog(next: CatalogRow[]): void {
  const previous = [...storeState().runtimeEnvironments]
  const replacedIds = replacedRuntimeEnvironmentIds(previous, next)
  const continuity = classifyPeerReplacements(previous, next, replacedIds)
  replaceRuntimeEnvironmentRevisions(
    next.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      pairingRevision: row.pairingRevision
    })),
    continuity
  )
  useAppStore.setState({ runtimeEnvironments: next })
  reconcileClientHostedBrowserCloseIntentsWithCatalog(useAppStore.getState, continuity)
}

function publishReady(sequence: number, pairingRevision: number, environmentId: string): void {
  storeState().runtimeStatusByEnvironmentId.delete(environmentId)
  applyRuntimeHostStatusSnapshot(
    {
      environmentId,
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
    (entry) => storeState().setRuntimeEnvironmentStatus(environmentId, entry)
  )
}

beforeEach(() => {
  // The shared harness resets the store snapshot; revisions are module state
  // the harness does not own, so each test starts without a carried pairing.
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  mockedSessionTabClose.mockReset()
  mockedSessionTabClose.mockResolvedValue('applied')
})

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
})

it('two same-host rotations with the third unknown holds then sends once after proof', async () => {
  const env = 'env-two-rot'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    storeState().recordClientHostedBrowserCloseIntents([
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'held-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      }
    ])
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'A' })])
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 3 })])
    publishReady(1, 3, env)
    // The unproven revision holds synchronously, so no close can follow.
    expect(tabCloseCalls()).toEqual([])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toHaveLength(1)
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 3, hostKeyFingerprint: 'A' })])
    publishReady(2, 3, env)
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['held-1']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
    publishReady(3, 3, env)
    // The wait above observed the cleared intents, so ready adds nothing.
    expect(tabClosePages()).toEqual(['held-1'])
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('ready before key proof replays on proof without another disconnect', async () => {
  const env = 'env-ready-proof'
  const ssh = {
    kind: 'ssh' as const,
    sshTargetId: 'target-proof',
    sshTargetGeneration: 1,
    localPort: 22_001,
    remotePort: 22
  }
  setCatalog([
    publicRuntimeEnvironment({
      id: env,
      pairingRevision: 1,
      hostKeyFingerprint: 'A',
      orcadDeployment: ssh
    })
  ])
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    storeState().recordClientHostedBrowserCloseIntents([
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'ready-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      }
    ])
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, orcadDeployment: ssh })])
    publishReady(1, 2, env)
    // The unproven revision holds synchronously, so no close can follow.
    expect(tabCloseCalls()).toEqual([])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toHaveLength(1)
    setCatalog([
      publicRuntimeEnvironment({
        id: env,
        pairingRevision: 2,
        hostKeyFingerprint: 'A',
        orcadDeployment: ssh
      })
    ])
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['ready-1']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a row cleared during the probe only invalidates itself', async () => {
  const env = 'env-probe-stale'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  let restoreProbeTransport: (() => void) | undefined
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'stale-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      },
      {
        environmentId: env,
        worktreeId: 'wt-2',
        browserPageId: 'live-2',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      }
    ])
    storeState().runtimeStatusByEnvironmentId.set(env, {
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
    replayClientHostedBrowserCloseIntents(env, useAppStore.getState)
    await vi.waitFor(() => expect(probeWaiting).toBe(true))
    storeState().clearClientHostedBrowserCloseIntents(env, ['stale-1'])
    probeGate.resolve()
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['live-2']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    restoreProbeTransport?.()
    replaceRuntimeEnvironmentReplacementsCleanup()
  }
})

function replaceRuntimeEnvironmentReplacementsCleanup(): void {
  replaceRuntimeEnvironmentRevisions([])
}

it('a revision-less disk row never reaches a replacement host', async () => {
  const env = 'env-legacy-drop'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    }, 'client')
    storeState().recordClientHostedBrowserCloseIntents([
      { environmentId: env, worktreeId: 'wt-1', browserPageId: 'legacy-1' }
    ])
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'B' })])
    publishReady(1, 2, env)
    // The replacement catalog drops the unproven row synchronously.
    expect(tabCloseCalls()).toEqual([])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a digest-bound row survives a restart same-host rotation', async () => {
  const env = 'env-restart-same'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    storeState().recordClientHostedBrowserCloseIntents([
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'restart-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      }
    ])
    replaceRuntimeEnvironmentRevisions([])
    resetClientHostedBrowserCloseReplayForTests()
    useAppStore.setState({
      runtimeEnvironments: [
        publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'A' })
      ]
    })
    replaceRuntimeEnvironmentRevisions([{ id: env, createdAt: 1, pairingRevision: 2 }])
    storeState().runtimeStatusByEnvironmentId.set(env, {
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
    replayClientHostedBrowserCloseIntents(env, useAppStore.getState)
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['restart-1']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('an X close failing after replacement records a bound row the new host never receives', async () => {
  const env = 'env-x-bound'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  try {
    useAppStore.setState({
      browserPagesByWorkspace: {
        ws: [
          {
            id: 'page-x',
            workspaceId: 'ws',
            worktreeId: 'wt-1',
            url: 'about:blank',
            title: '',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ]
      },
      browserTabsByWorktree: { 'wt-1': [makeWorkspaceRow('ws', 'wt-1')] },
      unifiedTabsByWorktree: {
        'wt-1': [
          {
            id: 'tab-ws',
            contentType: 'browser',
            entityId: 'ws',
            groupId: 'g1',
            worktreeId: 'wt-1',
            label: 'ws',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: true
    })
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        return { ok: true, result: { closed: true } }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    }, 'client')
    mockedSessionTabClose.mockImplementationOnce(async () => {
      setCatalog([
        publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'B' })
      ])
      return 'failed'
    })
    // The handle map carries an ownership write policy, so the synthetic
    // handle joins the live map in place (contribution-free, no presentation).
    storeState().remoteBrowserPageHandlesByPageId['page-x'] = {
      environmentId: env,
      remotePageId: 'x-page',
      restoredClientHosted: true
    }
    closeBrowserWorkspaceTabOnHosts({
      state: storeState(),
      worktreeId: 'wt-1',
      workspaceId: 'ws',
      visibleTabId: 'tab-ws',
      focusedEnvironmentId: null
    })
    await vi.waitFor(() => {
      const intents = storeState().clientHostedBrowserCloseIntentsByEnvironment[env] ?? []
      expect(intents).toHaveLength(1)
    })
    const recorded = storeState().clientHostedBrowserCloseIntentsByEnvironment[env]?.[0]
    expect(recorded?.pairingRevision).toBe(1)
    expect(recorded?.hostKeyFingerprint).toBe('A')
    publishReady(1, 2, env)
    // The mismatched replacement drops the row synchronously, so no close can follow.
    expect(tabClosePages()).toEqual([])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    delete storeState().remoteBrowserPageHandlesByPageId['page-x']
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('queues the same page once', async () => {
  const env = 'env-dedupe'
  setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 1, hostKeyFingerprint: 'A' })])
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    storeState().recordClientHostedBrowserCloseIntents([
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'dupe-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      },
      {
        environmentId: env,
        worktreeId: 'wt-1',
        browserPageId: 'dupe-1',
        pairingRevision: 1,
        hostKeyFingerprint: 'A'
      }
    ])
    publishReady(1, 1, env)
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['dupe-1']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
    // The cleared-intents wait observed the drain finish, so no second send can follow.
    expect(tabClosePages()).toEqual(['dupe-1'])
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a hydrated legacy row with equal revision fails closed on cold start', async () => {
  const env = 'env-hydrated-legacy'
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    })
    // Real schema hydration: a disk row from before digests, restored without
    // passing through record, at the same pairing revision the catalog lists.
    const hydrated = clientHostedBrowserCloseIntentSchema.parse({
      browserPageId: 'legacy-hydrated-1',
      worktreeId: 'wt-1',
      closedAt: 2,
      pairingRevision: 2
    })
    useAppStore.setState({ clientHostedBrowserCloseIntentsByEnvironment: { [env]: [hydrated] } })
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2 })])
    publishReady(1, 2, env)
    // Equal revision alone is not cross-start proof: zero sends, row dropped.
    expect(tabCloseCalls()).toEqual([])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a hydrated digest row held at cold start sends once the same-revision proof lands', async () => {
  const env = 'env-hydrated-proof'
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    const hydrated = clientHostedBrowserCloseIntentSchema.parse({
      browserPageId: 'proof-1',
      worktreeId: 'wt-1',
      closedAt: FRESH_CLOSED_AT,
      pairingRevision: 2,
      hostKeyFingerprint: 'A'
    })
    useAppStore.setState({ clientHostedBrowserCloseIntentsByEnvironment: { [env]: [hydrated] } })
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2 })])
    publishReady(1, 2, env)
    expect(tabCloseCalls()).toEqual([])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toHaveLength(1)
    // The first verified identity completion at the unchanged revision.
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'A' })])
    await vi.waitFor(() => expect(tabClosePages()).toEqual(['proof-1']))
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
    publishReady(2, 2, env)
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'A' })])
    expect(tabClosePages()).toEqual(['proof-1'])
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a hydrated digest row held at cold start drops when the same-revision proof mismatches', async () => {
  const env = 'env-hydrated-mismatch'
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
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
    const hydrated = clientHostedBrowserCloseIntentSchema.parse({
      browserPageId: 'mismatch-1',
      worktreeId: 'wt-1',
      closedAt: FRESH_CLOSED_AT,
      pairingRevision: 2,
      hostKeyFingerprint: 'A'
    })
    useAppStore.setState({ clientHostedBrowserCloseIntentsByEnvironment: { [env]: [hydrated] } })
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2 })])
    publishReady(1, 2, env)
    expect(tabCloseCalls()).toEqual([])
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toHaveLength(1)
    // A replacement host's proof at the same revision: zero sends, row dropped.
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'B' })])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
    publishReady(2, 2, env)
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2, hostKeyFingerprint: 'B' })])
    expect(tabCloseCalls()).toEqual([])
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a trusted re-close replaces a duplicate hydrated row and sends the new scope once', async () => {
  const env = 'env-dedupe-scope'
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    })
    // Old hydrated row for the same page at a different worktree.
    const hydrated = clientHostedBrowserCloseIntentSchema.parse({
      browserPageId: 'scope-1',
      worktreeId: 'wt-old',
      closedAt: 1,
      pairingRevision: 2
    })
    useAppStore.setState({ clientHostedBrowserCloseIntentsByEnvironment: { [env]: [hydrated] } })
    // A real new close of the same page in this process at the new worktree.
    storeState().recordClientHostedBrowserCloseIntents([
      { environmentId: env, worktreeId: 'wt-new', browserPageId: 'scope-1', pairingRevision: 2 }
    ])
    // The trusted new row replaces the duplicate; exactly one row remains.
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toHaveLength(1)
    expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]?.[0]?.worktreeId).toBe(
      'wt-new'
    )
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2 })])
    publishReady(1, 2, env)
    await vi.waitFor(() => expect(tabCloseCalls()).toHaveLength(1))
    // No wrong target and no duplicate: the single send names the new scope.
    expect(tabCloseCalls()[0]?.params.worktree).toBe('id:wt-new')
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
    // The cleared-row wait observed the drain finish, so no second send can follow.
    expect(tabCloseCalls()).toHaveLength(1)
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})

it('a scoped-hydration swap never inherits the previous live row standing', async () => {
  const env = 'env-hydration-swap'
  replaceRuntimeEnvironmentRevisions([])
  resetClientHostedBrowserCloseReplayForTests()
  try {
    installRpc(async (args) => {
      if (args.method === 'browser.tabClose') {
        return { ok: true, result: { closed: true } }
      }
      if (args.method === 'browser.goto') {
        return { ok: true, result: {} }
      }
      throw new Error(`unexpected RPC ${args.method}`)
    })
    storeState().recordClientHostedBrowserCloseIntents([
      { environmentId: env, worktreeId: 'wt-1', browserPageId: 'swap-1', pairingRevision: 2 }
    ])
    // Scoped hydration merges restored rows over the live map without clearing,
    // swapping in an old disk row under the same key.
    const hydrated = clientHostedBrowserCloseIntentSchema.parse({
      browserPageId: 'swap-1',
      worktreeId: 'wt-old',
      closedAt: 1,
      pairingRevision: 2
    })
    useAppStore.setState({
      clientHostedBrowserCloseIntentsByEnvironment: {
        ...storeState().clientHostedBrowserCloseIntentsByEnvironment,
        [env]: [hydrated]
      }
    })
    setCatalog([publicRuntimeEnvironment({ id: env, pairingRevision: 2 })])
    publishReady(1, 2, env)
    // Zero sends; the swapped-in row fails closed and is dropped.
    expect(tabCloseCalls()).toEqual([])
    await vi.waitFor(() =>
      expect(storeState().clientHostedBrowserCloseIntentsByEnvironment[env]).toBeUndefined()
    )
  } finally {
    replaceRuntimeEnvironmentRevisions([])
  }
})
