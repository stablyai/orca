// A desktop with thousands of workspaces, read by the page a phone app hosts. Every hop is product
// code: the desktop's RPC server and catalog method, the app's encrypted connection, the app-to-page
// bridge with its fixed reply limit, and the page's own client.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))

import { parsePairingCode } from '@orca/test-host/shared/remote-runtime/pairing/pairing'
import { setAppEnvironment } from '@orca/test-host/shared/app-lifecycle/app-environment'
import { MOBILE_BRIDGE_MAX_REPLY_BYTES } from '@orca/test-host/shared/mobile-bridge/mobile-bridge-frame-bytes'
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { WORKTREE_CATALOG_METHODS } from '@orca/test-host/main/runtime/rpc/methods/workspaces/worktree-catalog-methods'
import { partialRuntimeStore } from '@orca/test-host/main/runtime/construction/test-context/runtime-store-partial-fixture'
import type { ResolvedWorktree } from '@orca/test-host/main/runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { ResolvedWorktreeSnapshot } from '@orca/test-host/main/runtime/workspaces/catalog/runtime-resolved-worktree-cache'
import { composeWorktreeId } from '@orca/test-host/shared/worktree/id'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
import type { RpcResponse } from '@orca/test-mobile/transport/rpc/rpc-wire-types'
import { readWorktreeCatalogSnapshot } from '@orca/test-mobile/worktree/catalog/worktree-catalog-snapshot-client'
import { readHostedWorktreeCatalogSnapshot } from '@orca/test-mobile/worktree/catalog/worktree-catalog-page-read'
import { WORKTREE_PS_PAGE_MAX_BYTES } from '@orca/test-host/shared/worktree/catalog/worktree-catalog-pages'
import { worktreeInventoryCoverage } from '@orca/test-host/main/runtime/workspaces/catalog/runtime-worktree-inventory-coverage'
import { buildWorktreeListingPage } from '@orca/test-host/main/runtime/workspaces/catalog/worktree-listing-host-scope'
import { getRepoExecutionHostId } from '@orca/test-host/shared/execution-host/execution-host'
import { getRepoHostIdentity } from '@orca/test-host/shared/repository/repo-host-identity'
import { NO_WORKSPACE_ROW_FILTERS } from '@orca/test-host/shared/workspace-view/workspace-row-filters'
import type { Repo } from '@orca/test-host/shared/repository/repo-types'
import { getWorktreeRowIdentity } from '@orca/test-mobile/worktree/row-presentation/worktree-host-row-identity'
import {
  buildSections,
  NO_PROJECT_SECTION_CATALOG
} from '@orca/test-mobile/worktree/workspace-list/workspace-list-sections'
import { hostCatalogDependencies } from '@orca/test-mobile/host-screen/workspace-list/host-catalog-dependencies'
import { hostSectionCounts } from '@orca/test-mobile/host-screen/workspace-list/host-section-counts'
import { worktreeDisplayEmpty } from '@orca/test-mobile/host-screen/catalog/host-worktree-display'
import { legacyListingOmissions, legacyWorktreeListing } from './hosted-worktree-catalog-listing'
import { worktreePageStart } from './worktree-page-capability'
import type { Worktree } from '@orca/test-mobile/worktree/workspace-list/workspace-list-types'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '@orca/test-mobile/mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

// Invented rows at the size of a busy desktop: a third of the workspaces are stored SSH rows,
// and one long-lived workspace carries hundreds of agents.
function inventedRows(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => {
    const repo = `repo-${index % 40}`
    const server = index % 3 === 0 ? `ssh:box-${index % 4}` : null
    const path = `/work/${repo}/workspace-${index}`
    return {
      worktreeId: `${repo}::${path}`,
      worktreeInstanceId: `instance-${index}-${'x'.repeat(24)}`,
      repoId: `${repo}-${'r'.repeat(20)}`,
      repo,
      branch: `feature/branch-name-${index}`,
      displayName: `Workspace number ${index}`,
      path,
      hostId: server ?? 'local',
      liveTerminalCount: index % 5,
      hasAttachedPty: index % 5 > 0,
      unread: index % 9 === 0,
      isPinned: index % 50 === 0,
      linkedPR: null,
      lastActivityAt: 1_796_000_000_000 + index,
      // The desktop blanks the terminal preview before replying.
      preview: '',
      parent: { kind: 'none', detail: 'd'.repeat(150) },
      workspaceLineage: { parent: null, origin: 'o'.repeat(90) },
      notes: 'f'.repeat(2100),
      agents: Array.from({ length: index === 7 ? 940 : index % 2 }, (_agent, pane) => ({
        paneKey: `tab-${index}:${pane}:${'k'.repeat(60)}`,
        state: 'working',
        agentType: 'agent',
        updatedAt: index,
        activity: { listed: true, unread: false, detail: 'a'.repeat(110) },
        prompt: `Write the “report” for 张三 — ${'p'.repeat(150)}`,
        lastAssistantMessage: 'm'.repeat(160)
      }))
    }
  })
}

async function startDesktop(
  seed: { rows: Record<string, unknown>[]; repos?: Repo[] } | (() => OrcaRuntimeService)
) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-phone-page-catalog-'))
  setAppEnvironment({
    getPath: () => userDataPath,
    getAppPath: () => userDataPath,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const runtime = typeof seed === 'function' ? seed() : new OrcaRuntimeService()
  if (typeof seed !== 'function') {
    vi.spyOn(runtime, 'getWorktreePs').mockImplementation(async (limit = 200, ...options) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies synthetic wire rows rather than PTY/backend records.
      const worktrees = seed.rows.slice(0, limit) as never[]
      const repos = seed.repos ?? []
      const inventory = new Map(
        repos.map((repo) => [
          getRepoHostIdentity(repo),
          {
            path: repo.path,
            outcome:
              repo.id === 'cold-local'
                ? ('failed' as const)
                : getRepoExecutionHostId(repo).startsWith('ssh:')
                  ? ('last-stored' as const)
                  : ('current' as const)
          }
        ])
      )
      return {
        worktrees,
        totalCount: seed.rows.length,
        truncated: seed.rows.length > limit,
        ...(options[3]?.includeCoverage
          ? { coverage: worktreeInventoryCoverage(inventory, repos, worktrees) }
          : {})
      }
    })
  }
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...RUNTIME_CLIENT_CAPABILITY_METHODS, ...WORKTREE_CATALOG_METHODS]
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'mobile', name: 'Phone' })
  if (!offer.available) {
    throw new Error('pairing unavailable')
  }
  return parsePairingCode(offer.pairingUrl)!
}

function resolvedFixtureRow(repo: Repo): ResolvedWorktree {
  const git = {
    path: repo.path,
    head: 'a'.repeat(40),
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true
  }
  return {
    ...git,
    git,
    id: composeWorktreeId(repo.id, repo.path),
    repoId: repo.id,
    hostId: getRepoExecutionHostId(repo),
    displayName: repo.displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null
  }
}

class RuntimeCatalogProducerFixture extends OrcaRuntimeService {
  rows: ResolvedWorktree[] = []
  invalidateOnEnrichment = false

  constructor(private readonly registrations: Repo[]) {
    super(
      partialRuntimeStore({
        getRepos: () => registrations,
        getRepo: (id) => registrations.find((repo) => repo.id === id)
      })
    )
  }

  protected override async listResolvedWorktreeSnapshot(): Promise<ResolvedWorktreeSnapshot> {
    return {
      worktrees: this.rows,
      platformByRepoId: new Map(),
      inventory: new Map(
        this.registrations.map((repo) => [
          getRepoHostIdentity(repo),
          { path: repo.path, outcome: repo.connectionId ? 'last-stored' : 'current' }
        ])
      )
    }
  }

  protected override async refreshPtyWorktreeRecordsFromController(
    rows: ResolvedWorktree[]
  ): Promise<Set<string> | null> {
    if (this.invalidateOnEnrichment) {
      this.invalidateOnEnrichment = false
      this.invalidateResolvedWorktreeCache()
    }
    return super.refreshPtyWorktreeRecordsFromController(rows)
  }
}

// The app's sockets, so a test can cut the connection the way a network change does.
const appSockets: WebSocket[] = []
const RealWebSocket = globalThis.WebSocket
class TrackedWebSocket extends RealWebSocket {
  constructor(...args: ConstructorParameters<typeof WebSocket>) {
    super(...args)
    appSockets.push(this)
  }
}

/** The phone app: its real connection to the desktop, as the app's own client. */
async function connectApp(offer: NonNullable<ReturnType<typeof parsePairingCode>>) {
  globalThis.WebSocket = TrackedWebSocket
  const session = connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64)
  const app: RpcClient = createStableLogicalRpcClient(session, 'lan')
  cleanups.push(() => {
    app.close()
    globalThis.WebSocket = RealWebSocket
    appSockets.length = 0
  })
  await vi.waitFor(() => expect(app.getState()).toBe('connected'), { timeout: 20_000 })
  return app
}

type SendRequest = RpcClient['sendRequest']

/** The app's client with one request path replaced, for a desktop or a moment a test needs. */
function appClientWith(app: RpcClient, sendRequest: (send: SendRequest) => SendRequest): RpcClient {
  return { ...app, sendRequest: sendRequest((...args) => app.sendRequest(...args)) }
}

/** The page the app hosts, joined to the app's client by the app's own bridge. */
async function openPage(app: RpcClient): Promise<RpcClient> {
  const pair = createBridgePortPair({ rpc: app })
  cleanups.push(() => disposeBridgePortPair(pair))
  await pair.flush()
  return pair.client
}

const WORKSPACES = 4_030

function catalogPage(method: string, params: unknown): unknown {
  return method === 'worktree.ps' && params && typeof params === 'object' && 'page' in params
    ? params.page
    : null
}

// Each test pairs a phone over a real encrypted socket and reads through the page bridge.
describe('a phone page listing a desktop with thousands of workspaces', { timeout: 60_000 }, () => {
  it('admits actual producer scope and coverage, including rowless and view-hidden registrations', async () => {
    const ssh: Repo = {
      id: 'ssh-only',
      path: '/seed/ssh',
      displayName: 'Stored SSH',
      addedAt: 1,
      badgeColor: 'blue',
      connectionId: 'seeded'
    }
    const hidden: Repo = {
      id: 'hidden-local',
      path: '/seed/hidden',
      displayName: 'Hidden local',
      addedAt: 1,
      badgeColor: 'blue',
      hiddenAt: 1
    }
    const rowless: Repo = { ...ssh, id: 'other-host', connectionId: 'rowless' }
    let runtime: RuntimeCatalogProducerFixture | undefined
    const app = await connectApp(
      await startDesktop(() => {
        runtime = new RuntimeCatalogProducerFixture([ssh, hidden, rowless])
        return runtime
      })
    )
    if (!runtime) {
      throw new Error('production catalog fixture never started')
    }
    const legacy = await openPage(
      appClientWith(app, (send) => async (...args) => {
        const reply = await send(...args)
        return args[0] === 'status.get' && reply.ok
          ? { ...reply, result: { capabilities: [] } }
          : reply
      })
    )
    const empty = await readHostedWorktreeCatalogSnapshot(legacy, undefined)
    expect(empty.listing?.hostScope).toEqual({
      hostIds: [],
      omittedHostIds: ['local', 'ssh:rowless', 'ssh:seeded']
    })
    expect(
      worktreeDisplayEmpty({ rows: empty.worktrees, listing: empty.listing, source: 'legacy' })
    ).toBe(true)

    runtime.rows = [resolvedFixtureRow(ssh)]
    const storedOnly = await readHostedWorktreeCatalogSnapshot(legacy, empty)
    expect(storedOnly.listing).toMatchObject({
      enumerated: 1,
      truncated: false,
      hostScope: { hostIds: ['ssh:seeded'], omittedHostIds: ['local', 'ssh:rowless'] }
    })
    const clipped = buildWorktreeListingPage(
      [...storedOnly.worktrees, { ...storedOnly.worktrees[0]!, hostId: 'ssh:rowless' }],
      1,
      ['local', 'ssh:rowless', 'ssh:seeded']
    )
    const clippedListing = legacyWorktreeListing(clipped, clipped.worktrees.length)
    expect(clippedListing).toMatchObject({ enumerated: 1, totalCount: 2, truncated: true })
    expect(legacyListingOmissions(clippedListing)).toHaveLength(2)
    const page = await openPage(app)
    await expect(
      page.sendRequest('worktree.ps', { ...worktreePageStart(), unexpected: 'seeded-value' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    const complete = await readHostedWorktreeCatalogSnapshot(page, undefined)
    expect(complete.worktrees.map(getWorktreeRowIdentity)).toEqual([
      'ssh:seeded|ssh-only::/seed/ssh'
    ])
    expect(complete.listing?.coverage).toMatchObject({
      current: ['local\0hidden-local'],
      lastStored: ['ssh:rowless\0other-host', 'ssh:seeded\0ssh-only'],
      unknown: []
    })
    expect(
      hostCatalogDependencies(
        { rows: complete.worktrees, listing: complete.listing, source: 'live' },
        [ssh, hidden, rowless]
      ).mismatched.size
    ).toBe(0)

    runtime.invalidateOnEnrichment = true
    const crossed = await readHostedWorktreeCatalogSnapshot(page, complete)
    expect(crossed.listing?.coverage?.unknown).toEqual([
      ['local\0hidden-local', 'unobserved'],
      ['ssh:rowless\0other-host', 'unobserved'],
      ['ssh:seeded\0ssh-only', 'unobserved']
    ])
  })

  it('keeps the legacy read and delta for a desktop without paging', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    // The whole list is larger than the app can hand its page in one reply.
    const bytes = Buffer.byteLength(JSON.stringify(list.rows))
    expect(bytes).toBeGreaterThan(12_000_000)
    expect(bytes).toBeGreaterThan(MOBILE_BRIDGE_MAX_REPLY_BYTES)
    const app = await connectApp(await startDesktop(list))
    const page = await openPage(
      appClientWith(app, (send) => async (...args) => {
        expect(catalogPage(args[0], args[1])).toBeNull()
        const reply = await send(...args)
        if (args[0] === 'status.get' && reply.ok) {
          return { ...reply, result: { capabilities: [] } }
        }
        return reply
      })
    )

    const catalog = await readHostedWorktreeCatalogSnapshot(page, undefined)
    expect(catalog.paged).toBeUndefined()
    expect(catalog.worktrees).toHaveLength(WORKSPACES)
    // The desktop orders pinned and unread rows first, so the busiest workspace is found by id.
    const busiest = catalog.worktrees.find((row) => row.worktreeId === list.rows[7]!.worktreeId)
    expect(busiest?.agents).toHaveLength(940)

    list.rows = [...list.rows, ...inventedRows(WORKSPACES + 1).slice(-1)]
    const next = await readHostedWorktreeCatalogSnapshot(page, catalog)
    expect(next.worktrees).toHaveLength(WORKSPACES + 1)
  })

  it('reads one consistent list when the list changes during the read', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    const app = await connectApp(await startDesktop(list))
    let pageReads = 0
    let scans = 0
    const page = await openPage(
      appClientWith(app, (send) => async (...args) => {
        const page = catalogPage(args[0], args[1])
        if (page && typeof page === 'object' && 'cursor' in page && ++pageReads === 1) {
          list.rows = inventedRows(12)
        }
        if (page && typeof page === 'object' && 'reader' in page) {
          scans += 1
        }
        const reply = await send(...args)
        if (page) {
          expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(
            WORKTREE_PS_PAGE_MAX_BYTES
          )
        }
        return reply
      })
    )

    const expected = list.rows.map((row) => row.worktreeId).sort()
    const catalog = await readHostedWorktreeCatalogSnapshot(page, undefined)
    expect(pageReads).toBeGreaterThan(1)
    expect(scans).toBe(1)
    expect(catalog.worktrees.map((row) => row.worktreeId).sort()).toEqual(expected)

    expect((await readHostedWorktreeCatalogSnapshot(page, catalog)).worktrees).toHaveLength(12)
  })

  it('fails a read whose connection drops part-way, and reads the list after reconnecting', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    const app = await connectApp(await startDesktop(list))
    let listRequests = 0
    let pageReads = 0
    const page = await openPage(
      appClientWith(app, (send) => (...args) => {
        const page = catalogPage(args[0], args[1])
        if (page && typeof page === 'object' && 'reader' in page) {
          listRequests += 1
        }
        const sent = send(...args)
        if (page && typeof page === 'object' && 'cursor' in page && ++pageReads === 2) {
          appSockets.at(-1)!.close()
        }
        return sent
      })
    )

    // The page does not ask again by itself: the list screen reads again once the app reconnects.
    await expect(readHostedWorktreeCatalogSnapshot(page, undefined)).rejects.toThrow()
    expect(listRequests).toBe(1)
    await vi.waitFor(
      () => expect([appSockets.length > 1, app.getState()]).toEqual([true, 'connected']),
      { timeout: 20_000 }
    )
    expect((await readHostedWorktreeCatalogSnapshot(page, undefined)).worktrees).toHaveLength(
      WORKSPACES
    )
  })

  it('loads all identities when the legacy bridge refuses the 12 MB catalog', async () => {
    const rows = inventedRows(WORKSPACES)
    rows[1] = { ...rows[0], hostId: 'local' }
    const reposByKey = new Map<string, Repo>()
    for (const { repoId, repo, hostId } of rows) {
      if (typeof repoId !== 'string' || typeof repo !== 'string' || typeof hostId !== 'string') {
        throw new Error('incomplete seeded workspace')
      }
      const registration: Repo = {
        id: repoId,
        path: `/work/${repo}`,
        displayName: repo,
        addedAt: 1,
        badgeColor: 'blue',
        connectionId: hostId === 'local' ? undefined : hostId.slice('ssh:'.length)
      }
      reposByKey.set(getRepoHostIdentity(registration), registration)
    }
    const repos = [
      ...reposByKey.values(),
      {
        id: 'cold-local',
        path: '/work/cold-local',
        displayName: 'Cold local',
        addedAt: 1,
        badgeColor: 'blue'
      }
    ]
    const list = { rows: rows.slice(0, 40), repos }
    const app = await connectApp(await startDesktop(list))
    const message = "Method 'rpc.callInParts' is not available to mobile clients"
    const refusal: RpcResponse = { id: 'older', ok: false, error: { code: 'forbidden', message } }
    const page = await openPage(
      appClientWith(
        app,
        (send) =>
          async (...args) =>
            args[0] === 'rpc.callInParts' ? refusal : send(...args)
      )
    )

    expect((await readWorktreeCatalogSnapshot(page, undefined)).worktrees).toHaveLength(40)

    // The same desktop with the large list fails as before: the app joins the reply and cannot hand it over.
    list.rows = rows
    await expect(readWorktreeCatalogSnapshot(page, undefined)).rejects.toMatchObject({
      code: 'reply-too-large'
    })
    const catalog = await readHostedWorktreeCatalogSnapshot(page, undefined)
    expect(catalog.listing?.coverage?.unknown).toEqual([['local\0cold-local', 'failed']])
    expect(catalog.listing?.coverage?.lastStored).toEqual(
      repos
        .filter((repo) => repo.connectionId)
        .map(getRepoHostIdentity)
        .sort()
    )
    const sections = buildSections(
      (_key, fallback) => fallback,
      catalog.worktrees,
      'name',
      NO_WORKSPACE_ROW_FILTERS,
      '',
      'none',
      new Set(),
      { ...NO_PROJECT_SECTION_CATALOG, repos }
    )
    const rendered = sections.flatMap((section) =>
      section.data.map(({ row }) => getWorktreeRowIdentity(row))
    )
    expect(rendered).toHaveLength(WORKSPACES)
    expect(new Set(rendered).size).toBe(WORKSPACES)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: expects the synthetic rows’ original identities independently of wire admission.
    expect(rendered.sort()).toEqual((rows as Worktree[]).map(getWorktreeRowIdentity).sort())
    const display = { rows: catalog.worktrees, source: 'live' as const, listing: catalog.listing }
    const dependencies = hostCatalogDependencies(display, repos)
    expect(
      hostSectionCounts({ sections, display, repos, groups: [], feed: false, dependencies })
    ).toEqual(
      new Map([
        ['pinned', null],
        ['all', null]
      ])
    )
  })
})
