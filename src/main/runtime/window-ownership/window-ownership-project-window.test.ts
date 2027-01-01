// Invariant tests for project-window ownership (re-created worktrees, bounded row wait, stable window numbers, closing-window guard).
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { OwnershipMovedNotice } from '#shared/window-ownership/window-ownership-contracts'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type {
  CrossStoreWorkspaceLineage,
  WorktreeLineage
} from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { bumpLocalWorktreeScanGeneration } from '../../workspaces/catalog/local-worktree-scan-generation'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { createProjectCatalogTestHosts } from '../mobile-desktop-relay/mobile-relay-server-project-catalogs.test-fixture'
import { PairedServerRelay } from '../rpc/server/paired-server-relay'
import type { RemoteLayoutUpstreamCallbacks } from '../workspace-layout/remote-server-layout-client'
import { resolvedWorktreeRow } from '../workspaces/catalog/resolved-worktree-row'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { OrcaRuntimeService } from '../orca-runtime'
import { restoreRecord, wsClaim } from './window-ownership-service.test-fixture'
import { WindowOwnershipService, type WindowOwnershipServiceOptions } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = 'repo-a::/tmp/ws-1'
const WS_2 = 'repo-a::/tmp/ws-2'
const WS_B = 'repo-b::/tmp/ws-b'
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)
const ID_B = workspaceIdentityOf(HOST, WS_B)

function row(id: string, repoId = REPO_A, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    instanceId: `${id}-inst`,
    path: `/tmp/${id}`,
    head: 'abc',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: HOST,
    ...overrides
  }
}

function verifiedServerStatus(environmentId: string): RuntimeHostStatusSnapshot {
  return {
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: `rt-${environmentId}`,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
    }
  }
}

function makeHarness(
  initialRows: Worktree[],
  options?: WindowOwnershipServiceOptions,
  waitForInitialRows?: () => Promise<void>
) {
  const rows = [...initialRows]
  const lineageById: Record<string, WorktreeLineage> = {}
  const live = new Set<string>([MAIN_WINDOW_KEY])
  let releaseMode: 'auto' | 'manual' = 'auto'
  const pendingReleases: {
    windowKey: string
    request: { transferId: string; workspaces: readonly string[] }
    answer: (r: { transferId: string; heldInput: Record<string, never[]> } | null) => void
  }[] = []
  const getMembershipInput = vi.fn(() => ({ rows: [...rows], lineageById: { ...lineageById } }))
  const notices: OwnershipMovedNotice[] = []
  const ports: Partial<WindowOwnershipPorts> = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: (req) => {
        live.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => live.has(key),
      destroyWindow: (key) => void live.delete(key),
      closeWindow: (key) => void live.delete(key),
      focusWindow: () => true,
      requestRelease: (windowKey, request) =>
        releaseMode === 'auto'
          ? Promise.resolve({ transferId: request.transferId, heldInput: {} })
          : new Promise((resolve) => {
              pendingReleases.push({ windowKey, request, answer: resolve })
            }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: (_, notice) => notices.push(notice),
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: (_ptyId, target) => target === MAIN_WINDOW_KEY || live.has(target),
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: { publishOwnerChange: () => {} },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput,
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([
          projectIdentityOf(HOST, REPO_A),
          projectIdentityOf(HOST, REPO_B)
        ]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: (hostId, key) => {
        const found = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === key)
        return found
          ? { exists: true, isArchived: false, instanceId: found.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null,
      ...(waitForInitialRows ? { waitForInitialRows } : {})
    }
  }
  const service = new WindowOwnershipService(ports, options)
  return {
    service,
    windows: ports.windows,
    notices,
    rows,
    lineageById,
    live,
    pendingReleases,
    manualRelease: () => {
      releaseMode = 'manual'
    }
  }
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}

describe('WindowOwnershipService project-window invariants', () => {
  it('releases only the removed project reservations while another host is offline', async () => {
    const { service, live } = makeHarness([])
    const offline = { ...wsClaim(WS_B), hostId: 'runtime:offline' } as const
    const remoteTwin = workspaceIdentityOf(offline.hostId, WS_2)
    live.add('mixed')
    await service.beginRestore(Promise.resolve([restoreRecord('mixed', wsClaim(WS_1), offline)]), {
      [ID_2]: 'mixed',
      [remoteTwin]: 'mixed',
      [ID_B]: 'mixed'
    })
    expect(service.ownerOf(ID_2)).toBe('mixed')
    service.itemGone({ kind: 'project', hostId: HOST, repoId: REPO_A })
    await service.reconcileMembershipNow()
    expect(service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(remoteTwin)).toBe('mixed')
    expect(service.ownerOf(ID_B)).toBe('mixed')
  })

  it('gives a server project window the workspaces the server lists, now and later', async () => {
    const runtime = new OrcaRuntimeService(partialRuntimeStore({}))
    const { windows, notices } = makeHarness([])
    runtime.parts.window.windowOwnership.setPorts({ windows })
    const upstream: RemoteLayoutUpstreamCallbacks[] = []
    const status = verifiedServerStatus('box')
    runtime.parts.layout.remoteServerLayouts.attachTransport({
      getInitialStatuses: () => [status],
      getStatus: () => status,
      onStatusChanged: () => () => {},
      subscribeLayout: async (_environmentId, callbacks) => {
        upstream.push(callbacks)
        return { close: () => {} }
      },
      applyLayout: async () => null
    })
    const send = (result: unknown): void =>
      upstream[0].onResponse({ id: 'layout', ok: true, result, _meta: { runtimeId: 'rt-box' } })
    const entry = (key: string) => ({
      key,
      layout: { worktreeId: key, groups: [], tabs: [], editorFiles: [], browserTabs: [] }
    })
    const owner = (key: string) =>
      runtime.parts.window.windowOwnership.ownerOf(workspaceIdentityOf('runtime:box', key))
    send({ type: 'snapshot', seq: 1, epoch: 'e', workspaces: [entry(WS_1), entry(WS_B)] })

    const claimed = await runtime.parts.window.windowOwnership.claim(
      { kind: 'project', hostId: 'runtime:box', repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const windowKey = claimed.ok ? claimed.windowKey : claimed.code
    expect(owner(WS_1)).toBe(windowKey)

    send({ type: 'workspace', seq: 2, ...entry(WS_2) })
    await vi.waitFor(() => expect(owner(WS_2)).toBe(windowKey))
    expect(owner(WS_B)).toBe(MAIN_WINDOW_KEY)

    send({ type: 'removed', seq: 3, key: WS_1 })
    await runtime.parts.window.windowOwnership.reconcileMembershipNow()
    expect(owner(WS_1)).toBe(windowKey)

    vi.spyOn(runtime.parts.sidebar.ownershipRows, 'peekSnapshot').mockReturnValue({
      revision: 1,
      servers: [{ hostId: 'runtime:box', freshness: 'live', host: null, rows: [] }]
    })
    await runtime.parts.window.windowOwnership.reconcileMembershipNow()
    expect(owner(WS_1)).toBe(MAIN_WINDOW_KEY)
    expect(notices.at(-1)).toMatchObject({
      workspaces: [workspaceIdentityOf('runtime:box', WS_1)],
      reason: 'item-gone'
    })
    expect(owner(WS_2)).toBe(windowKey)
  })

  it('transfers paired project rows and their local children without taking unrelated twins', async () => {
    const parentId = '00000000-0000-4000-8000-000000000001'
    let installationId = parentId
    const childKey = worktreeWorkspaceKey(WS_B)
    const store = partialRuntimeStore({
      getAllCrossStoreWorkspaceLineage: () => ({
        [childKey]: {
          childWorkspaceKey: childKey,
          childInstanceId: 'child',
          parent: {
            installationId: parentId,
            workspaceKey: worktreeWorkspaceKey(WS_1),
            instanceId: 'root'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        } satisfies CrossStoreWorkspaceLineage
      })
    })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime.parts.host, 'readStoreInstallationId').mockResolvedValue('desktop')
    const { windowOwnership } = runtime.parts.window
    windowOwnership.setPorts({ windows: makeHarness([]).windows })
    const relay = new PairedServerRelay({
      runtime,
      events: runtime.parts.events,
      sidebar: runtime.parts.sidebar,
      window: runtime.parts.window,
      workers: runtime.parts.workers,
      workspaces: runtime.parts.workspaces,
      userDataPath: tmpdir(),
      identity: { deviceRegistry: null },
      nativeChatDefault: () => false,
      savedSessionOf: (hostId) => runtime.parts.sessions.getWorkspaceSessionForHost(hostId)
    })
    const { hosts, pairingRevisions, watches } = createProjectCatalogTestHosts(['box', 'other'])
    let runtimeId = 'rt-box'
    let rowsReply = Promise.withResolvers<void>()
    rowsReply.resolve()
    const worktrees = [
      { worktreeId: WS_1, repoId: REPO_A, worktreeInstanceId: 'root' },
      { worktreeId: WS_B, repoId: REPO_B }
    ]
    relay.setHosts({
      ...hosts,
      list: async () => {
        const listing = await hosts.list()
        const box = listing.statusByEnvironmentId.get('box')
        if (box?.status) {
          box.status = { ...box.status, runtimeId, hostDescriptor: { installationId } }
        }
        return {
          ...listing,
          environments: listing.environments.map((environment) =>
            environment.id === 'box' ? { ...environment, runtimeId } : environment
          )
        }
      },
      resolve: async () => null,
      hostsBrowserPage: () => false,
      call: async (host, method, params, options) => {
        if (method !== 'rpc.callInParts' && method !== 'worktree.ps') {
          return hosts.call(host, method, params, options)
        }
        await rowsReply.promise
        return { id: method, ok: true, _meta: { runtimeId }, result: { worktrees: [...worktrees] } }
      },
      watchChanges: (host, expected, callbacks) => {
        const watch = hosts.watchChanges(host, expected, callbacks)
        callbacks.onChange({ catalog: false })
        return watch
      }
    })
    const hostId = 'runtime:box'
    const owner = (id: string) => windowOwnership.ownerOf(workspaceIdentityOf(hostId, id))
    try {
      const claim = await windowOwnership.claim(
        { kind: 'project', hostId, repoId: REPO_A },
        'new-window',
        { cause: 'user' }
      )
      if (!claim.ok) {
        throw new Error(claim.code)
      }
      await vi.waitFor(() => expect(owner(WS_1)).toBe(claim.windowKey))
      const box = () =>
        runtime.parts.sidebar.ownershipRows.peekSnapshot().servers.find((s) => s.hostId === hostId)
      const listedId = () => box()?.host?.installationId
      expect(listedId()).toBe(parentId)
      await runtime.parts.workspaceCreation.noteWorkspaceCreated(
        row(WS_B, REPO_B, { instanceId: 'child' })
      )
      await vi.waitFor(() => expect(windowOwnership.ownerOf(ID_B)).toBe(claim.windowKey))
      worktrees.push({ worktreeId: WS_2, repoId: REPO_A })
      watches.get('box')?.callbacks.onChange({ catalog: false })
      await vi.waitFor(() => expect(owner(WS_2)).toBe(claim.windowKey))
      expect(owner(WS_B)).toBe(MAIN_WINDOW_KEY)
      expect(windowOwnership.ownerOf(workspaceIdentityOf('runtime:other', WS_1))).toBe(
        MAIN_WINDOW_KEY
      )
      expect(windowOwnership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

      const relist = async () => {
        rowsReply = Promise.withResolvers()
        await runtime.parts.sidebar.ownershipRows.sync()
        await windowOwnership.reconcileMembershipNow()
      }
      const answer = async () => {
        rowsReply.resolve()
        await runtime.parts.sidebar.ownershipRows.refresh('box')
        await windowOwnership.reconcileMembershipNow()
      }
      const childOwners: string[] = []
      const stopOwners = windowOwnership.onStateChanged(() =>
        childOwners.push(windowOwnership.ownerOf(ID_B))
      )
      for (runtimeId of ['rt-restarted', 'rt-restarted-before-answering']) {
        await relist()
        expect(box()?.freshness).toBe('unverifiable')
        expect(windowOwnership.ownerOf(ID_B)).toBe(claim.windowKey)
      }
      await answer()
      stopOwners()
      expect(box()?.freshness).toBe('live')
      expect(windowOwnership.ownerOf(ID_B)).toBe(claim.windowKey)
      expect(childOwners).not.toContain(MAIN_WINDOW_KEY)

      pairingRevisions.set('box', 2)
      await relist()
      expect(box()?.rows).toEqual([])
      expect(windowOwnership.ownerOf(ID_B)).toBe(MAIN_WINDOW_KEY)
      await answer()
      expect(windowOwnership.ownerOf(ID_B)).toBe(claim.windowKey)

      installationId = '00000000-0000-4000-8000-000000000002'
      const notifiedIds: (string | null | undefined)[] = []
      const stop = runtime.parts.sidebar.ownershipRows.revision.onChange(() =>
        notifiedIds.push(listedId())
      )
      await runtime.parts.sidebar.ownershipRows.sync()
      stop()
      expect(notifiedIds[0]).toBe(installationId)
      expect(listedId()).toBe(installationId)
      await vi.waitFor(() => expect(windowOwnership.ownerOf(ID_B)).toBe(MAIN_WINDOW_KEY))
      expect(owner(WS_1)).toBe(claim.windowKey)
      await windowOwnership.handleWindowClosing(claim.windowKey, null)
      expect(owner(WS_1)).toBe(MAIN_WINDOW_KEY)
      expect(owner(WS_2)).toBe(MAIN_WINDOW_KEY)
      expect(runtime.parts.sidebar.ownershipRows.peekSnapshot().servers).toEqual([])
      expect(watches.has('other')).toBe(false)
      expect(watches.get('box')?.closed).toBe(true)
    } finally {
      relay.setHosts(null)
    }
  })

  it('post-scan restore membership refresh serializes behind queued releases and in-flight claim transfers without overwriting applied owners mid-transfer', async () => {
    // Part A: queued release mid-quiesce must finish before post-scan refresh runs.
    let resolveRowsA!: () => void
    const rowsScanA = new Promise<void>((resolve) => {
      resolveRowsA = resolve
    })
    const hA = makeHarness([row(WS_1)], undefined, () => rowsScanA)
    hA.live.add('win-proj-a')
    const restoreA = hA.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-proj-a',
          kind: 'project' as const,
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project' as const, hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        }
      ])
    )
    await hA.service.claimsReady
    expect(hA.service.ownerOf(ID_1)).toBe('win-proj-a')

    hA.manualRelease()
    const releaseRun = hA.service.release('win-proj-a')
    await flushMicrotasks()
    expect(hA.pendingReleases).toHaveLength(1)

    // Initial scan finishes while release holds the mutation queue; refresh must wait behind release.
    hA.rows.push(row(WS_2))
    resolveRowsA()
    await flushMicrotasks()
    expect(hA.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    const relReq = hA.pendingReleases.shift()!
    relReq.answer({ transferId: relReq.request.transferId, heldInput: {} })
    await Promise.all([releaseRun, restoreA])
    expect(hA.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(hA.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)

    // Part B: in-flight claim transfer holding a workspace lock must finish before post-scan refresh updates that workspace.
    let resolveRowsB!: () => void
    const rowsScanB = new Promise<void>((resolve) => {
      resolveRowsB = resolve
    })
    const hB = makeHarness([], { initialRowsWaitTimeoutMs: 5 }, () => rowsScanB)
    const restoreB = hB.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-proj-b',
          kind: 'project' as const,
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project' as const, hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        }
      ])
    )
    await hB.service.claimsReady
    expect(hB.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    hB.rows.push(row(WS_1))
    hB.manualRelease()
    const claimRun = hB.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    await vi.waitFor(() => {
      expect(hB.pendingReleases).toHaveLength(1)
    })

    // Scan resolves while claim(WS_1) is mid-quiesce; ID_1 must stay on MAIN until claim commits.
    hB.rows.push(row(WS_2))
    resolveRowsB()
    await flushMicrotasks()
    expect(hB.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    const claimReq = hB.pendingReleases.shift()!
    claimReq.answer({ transferId: claimReq.request.transferId, heldInput: {} })
    const [claimRes] = await Promise.all([claimRun, restoreB])
    expect(claimRes.ok).toBe(true)
    const claimedWin = claimRes.ok ? claimRes.windowKey : ''
    expect(hB.service.ownerOf(ID_1)).toBe(claimedWin)
    expect(hB.service.ownerOf(ID_2)).toBe('win-proj-b')
  })

  it('refreshes revision-stale resolved worktrees for newly added project claims without rescanning unchanged inventory past TTL', async () => {
    const repoCId = 'repo-c'
    const wsC = `${repoCId}::/tmp/ws-c`
    const idC = workspaceIdentityOf(HOST, wsC)
    const makeRepo = (id: string, path: string, addedAt: number): Repo => ({
      id,
      path,
      displayName: id,
      badgeColor: '#000000',
      addedAt
    })
    const toResolvedRow = (worktreeId: string, repo: Repo): ResolvedWorktree => {
      const wt = resolvedWorktreeRow(worktreeId, HOST, repo, undefined)
      if (!wt) {
        throw new Error(`Invalid worktree id: ${worktreeId}`)
      }
      return wt
    }

    const repoA = makeRepo(REPO_A, '/tmp/ws-1', 1)
    const repos: Repo[] = [repoA]
    let listedRows: ResolvedWorktree[] = [toResolvedRow(WS_1, repoA)]
    let scanGate: PromiseWithResolvers<void> | null = null

    const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => repos }))
    expect(runtime.parts.sidebar.workspaceRows).toBeNull()
    const { windowOwnership } = runtime.parts.window
    windowOwnership.setPorts({ windows: makeHarness([]).windows })

    const computeSpy = vi
      .spyOn(runtime.parts.catalog.worktreeCatalog, 'compute')
      .mockImplementation(async () => {
        const gate = scanGate
        if (gate) {
          await gate.promise
        }
        return { worktrees: [...listedRows], platformByRepoId: new Map() }
      })

    // Warm the fleet snapshot for project A before any window claims exist.
    await runtime.parts.catalog.listResolvedWorktrees()
    expect(computeSpy).toHaveBeenCalledTimes(1)

    // Register project B and advance the inventory revision before any claim or watch exists.
    const repoB = makeRepo(REPO_B, '/tmp/ws-b', 2)
    repos.push(repoB)
    listedRows = [...listedRows, toResolvedRow(WS_B, repoB)]
    bumpLocalWorktreeScanGeneration(REPO_B)

    // Hold the revision-stale rescan past the 300 ms wait and past claim commit.
    scanGate = Promise.withResolvers<void>()
    const claimB = await windowOwnership.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_B },
      'new-window',
      { cause: 'user' }
    )
    expect(claimB.ok).toBe(true)
    if (!claimB.ok) {
      throw new Error(claimB.code)
    }
    expect(windowOwnership.ownerOf(ID_B)).toBe(MAIN_WINDOW_KEY)
    expect(windowOwnership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    // Release the scan without emitting any repo/worktree event; the watch must reconcile B.
    scanGate.resolve()
    scanGate = null
    await vi.waitFor(() => {
      expect(windowOwnership.ownerOf(ID_B)).toBe(claimB.windowKey)
    })
    expect(windowOwnership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(computeSpy).toHaveBeenCalledTimes(2)

    // Close B's window so the watch tears down, then verify fast completion transfers on first claim.
    await windowOwnership.handleWindowClosing(claimB.windowKey, null)
    const repoC = makeRepo(repoCId, '/tmp/ws-c', 3)
    repos.push(repoC)
    listedRows = [...listedRows, toResolvedRow(wsC, repoC)]
    bumpLocalWorktreeScanGeneration(repoCId)

    const claimC = await windowOwnership.claim(
      { kind: 'project', hostId: HOST, repoId: repoCId },
      'new-window',
      { cause: 'user' }
    )
    expect(claimC.ok).toBe(true)
    if (!claimC.ok) {
      throw new Error(claimC.code)
    }
    expect(windowOwnership.ownerOf(idC)).toBe(claimC.windowKey)
    expect(windowOwnership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(windowOwnership.ownerOf(ID_B)).toBe(MAIN_WINDOW_KEY)
    expect(computeSpy).toHaveBeenCalledTimes(3)

    // With unchanged inventory past the 1 s TTL, repeated claims must trigger zero extra scans.
    await windowOwnership.handleWindowClosing(claimC.windowKey, null)
    const futureNow = Date.now() + 5_000
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(futureNow)
    try {
      expect(runtime.parts.catalog.worktreeCatalog.isFresh()).toBe(false)
      const scansBefore = computeSpy.mock.calls.length
      for (let i = 1; i <= 100; i += 1) {
        const claimA = await windowOwnership.claim(
          { kind: 'project', hostId: HOST, repoId: REPO_A },
          'new-window',
          { cause: 'user' }
        )
        expect(claimA.ok).toBe(true)
        if (!claimA.ok) {
          throw new Error(claimA.code)
        }
        expect(windowOwnership.ownerOf(ID_1)).toBe(claimA.windowKey)
        await windowOwnership.handleWindowClosing(claimA.windowKey, null)
        if (i === 10 || i === 100) {
          expect(computeSpy).toHaveBeenCalledTimes(scansBefore)
        }
      }
    } finally {
      nowSpy.mockRestore()
    }
  })

  it.each([
    { rowCount: 750, readerCount: 10 },
    { rowCount: 7_500, readerCount: 100 }
  ])(
    'disposes fallback membership watch on final close without post-close scans or reconciliations ($rowCount rows, $readerCount readers)',
    async ({ rowCount, readerCount }) => {
      const makeRepo = (id: string, path: string, addedAt: number): Repo => ({
        id,
        path,
        displayName: id,
        badgeColor: '#000000',
        addedAt
      })
      const toResolvedRow = (worktreeId: string, repo: Repo): ResolvedWorktree => {
        const wt = resolvedWorktreeRow(worktreeId, HOST, repo, undefined)
        if (!wt) {
          throw new Error(`Invalid worktree id: ${worktreeId}`)
        }
        return wt
      }

      const repoA = makeRepo(REPO_A, '/tmp/ws-1', 1)
      const extraRepos = Array.from({ length: 10 }, (_, i) =>
        makeRepo(`repo-extra-${i}`, `/tmp/repo-extra-${i}`, i + 2)
      )
      const repos: Repo[] = [repoA, ...extraRepos]
      const extraRowCount = rowCount - 2
      const listedRows: ResolvedWorktree[] = [
        toResolvedRow(WS_1, repoA),
        ...Array.from({ length: extraRowCount }, (_, i) => {
          const extraRepo = extraRepos[i % extraRepos.length]
          return toResolvedRow(`${extraRepo.id}::/tmp/${extraRepo.id}-ws-${i}`, extraRepo)
        })
      ]
      let scanGate: PromiseWithResolvers<void> | null = null

      const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => repos }))
      expect(runtime.parts.sidebar.workspaceRows).toBeNull()
      const { windowOwnership } = runtime.parts.window
      windowOwnership.setPorts({ windows: makeHarness([]).windows })

      const computeSpy = vi
        .spyOn(runtime.parts.catalog.worktreeCatalog, 'compute')
        .mockImplementation(async () => {
          const gate = scanGate
          if (gate) {
            await gate.promise
          }
          return { worktrees: [...listedRows], platformByRepoId: new Map() }
        })
      const reconcileSpy = vi.spyOn(windowOwnership, 'scheduleMembershipReconcile')
      const pruneSpy = vi.spyOn(
        runtime.parts.workspaceCreation,
        'prunePendingCreatedWorktreesFromScan'
      )

      // Warm fleet snapshot across repo A and the 10 extra repos before any claims exist.
      await runtime.parts.catalog.listResolvedWorktrees()
      expect(computeSpy).toHaveBeenCalledTimes(1)

      // Add repo B, bump inventory revision, start concurrent readers, and claim B past the wait.
      const repoB = makeRepo(REPO_B, '/tmp/ws-b', 12)
      repos.push(repoB)
      listedRows.push(toResolvedRow(WS_B, repoB))
      expect(listedRows).toHaveLength(rowCount)
      bumpLocalWorktreeScanGeneration(REPO_B)

      scanGate = Promise.withResolvers<void>()
      const readers = Array.from({ length: readerCount }, () =>
        runtime.parts.catalog.listResolvedWorktrees()
      )
      const claimB = await windowOwnership.claim(
        { kind: 'project', hostId: HOST, repoId: REPO_B },
        'new-window',
        { cause: 'user' }
      )
      expect(claimB.ok).toBe(true)
      if (!claimB.ok) {
        throw new Error(claimB.code)
      }
      expect(computeSpy).toHaveBeenCalledTimes(2)

      // Queue a follow-up refresh while in flight, then close the sole claimed window.
      runtime.parts.events.notifyReposChangedForRemoteClients()
      await windowOwnership.handleWindowClosing(claimB.windowKey, null)
      expect(runtime.parts.catalog.resolvedWorktrees.onInvalidate).toBeUndefined()

      const computesAtClose = computeSpy.mock.calls.length
      const reconcilesAtClose = reconcileSpy.mock.calls.length
      const prunesAtClose = pruneSpy.mock.calls.length

      // Advance inventory revision before the in-flight scan resolves; disposed watch must not rerun or reconcile.
      bumpLocalWorktreeScanGeneration(REPO_A)
      scanGate.resolve()
      scanGate = null
      const readerResults = await Promise.all(readers)
      await flushMicrotasks()

      expect(readerResults).toHaveLength(readerCount)
      for (const rows of readerResults) {
        expect(rows).toHaveLength(rowCount)
      }
      expect(computeSpy.mock.calls.length - computesAtClose).toBe(0)
      expect(reconcileSpy.mock.calls.length - reconcilesAtClose).toBe(0)
      expect(pruneSpy.mock.calls.length - prunesAtClose).toBe(0)

      // Live replacement: closing a queued watcher and claiming a replacement while in flight must only reconcile the replacement with 0 extra computes.
      scanGate = Promise.withResolvers<void>()
      const claimB2 = await windowOwnership.claim(
        { kind: 'project', hostId: HOST, repoId: REPO_B },
        'new-window',
        { cause: 'user' }
      )
      expect(claimB2.ok).toBe(true)
      if (!claimB2.ok) {
        throw new Error(claimB2.code)
      }
      expect(computeSpy).toHaveBeenCalledTimes(3)

      runtime.parts.events.notifyReposChangedForRemoteClients()
      await windowOwnership.handleWindowClosing(claimB2.windowKey, null)

      const claimReplacement = await windowOwnership.claim(
        { kind: 'project', hostId: HOST, repoId: REPO_A },
        'new-window',
        { cause: 'user' }
      )
      expect(claimReplacement.ok).toBe(true)
      if (!claimReplacement.ok) {
        throw new Error(claimReplacement.code)
      }
      expect(computeSpy).toHaveBeenCalledTimes(3)

      const computesBeforeResolve = computeSpy.mock.calls.length
      const reconcilesBeforeResolve = reconcileSpy.mock.calls.length
      const prunesBeforeResolve = pruneSpy.mock.calls.length

      bumpLocalWorktreeScanGeneration(REPO_B)
      scanGate.resolve()
      scanGate = null
      await flushMicrotasks()

      expect(computeSpy.mock.calls.length - computesBeforeResolve).toBe(0)
      expect(reconcileSpy.mock.calls.length - reconcilesBeforeResolve).toBe(1)
      expect(pruneSpy.mock.calls.length - prunesBeforeResolve).toBe(1)
      expect(windowOwnership.ownerOf(ID_1)).toBe(claimReplacement.windowKey)

      await windowOwnership.handleWindowClosing(claimReplacement.windowKey, null)
    }
  )
})
