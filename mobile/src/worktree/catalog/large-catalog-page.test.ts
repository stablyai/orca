// A desktop with thousands of workspaces, read by the page a phone app hosts. Every hop is product
// code: the desktop's RPC server and catalog method, the app's encrypted connection, the app-to-page
// bridge with its fixed reply limit, and the page's own client.
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { WORKTREE_METHODS } from '@orca/test-host/main/runtime/rpc/methods/workspaces/worktree'
import { Store } from '@orca/test-host/main/persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '@orca/test-host/main/persistence/persistence-test-harness'
import { requestWorktreeRemove } from '@orca/test-mobile/host-screen/workspace-actions/worktree-remove-request'
import { RemoteRuntimeSharedControlConnection } from '@orca/test-host/shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '@orca/test-host/shared/remote-runtime/pairing/paired-runtime-connection'
import { worktreeRemovalReplyTimeoutMs } from '@orca/test-host/shared/worktree/removal/archive-hook-removal-gate'
import { installRealWorkerThreadChildProcesses } from '@orca/test-host/main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { loadWorktreeRemovalRecords } from '@orca/test-host/main/workspaces/removal/worktree-background-removal'
import { closeWorktreeRemovalRecords } from '@orca/test-host/main/workspaces/removal/worktree-removal-table'
import { LocalPtyProvider } from '@orca/test-host/main/providers/local-pty/local-pty-provider'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))

import { parsePairingCode } from '@orca/test-host/shared/remote-runtime/pairing/pairing'
import { MOBILE_BRIDGE_MAX_REPLY_BYTES } from '@orca/test-host/shared/mobile-bridge/mobile-bridge-frame-bytes'
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { WORKTREE_CATALOG_METHODS } from '@orca/test-host/main/runtime/rpc/methods/workspaces/worktree-catalog-methods'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
import type { RpcResponse } from '@orca/test-mobile/transport/rpc/rpc-wire-types'
import { readWorktreeCatalogSnapshot } from '@orca/test-mobile/worktree/catalog/worktree-catalog-snapshot-client'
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

// Invented rows at the size of a busy desktop: a third of the workspaces live on paired servers,
// and one long-lived workspace carries hundreds of agents.
function inventedRows(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => {
    const repo = `repo-${index % 40}`
    const server = index % 3 === 0 ? `server-${index % 4}` : null
    const path = `/work/${repo}/workspace-${index}`
    return {
      worktreeId: `${repo}::${path}`,
      worktreeInstanceId: `instance-${index}-${'x'.repeat(24)}`,
      repoId: `${repo}-${'r'.repeat(20)}`,
      repo,
      branch: `feature/branch-name-${index}`,
      displayName: `Workspace number ${index}`,
      path,
      hostId: server ? `runtime:${server}` : 'local',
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
      notes: 'f'.repeat(1400),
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

async function startDesktop(list: { rows: Record<string, unknown>[] }) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-phone-page-catalog-'))
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'getWorktreePs').mockImplementation(async (limit = 200) => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows are opaque to every hop under test; only their size and ids matter here.
    worktrees: list.rows.slice(0, limit) as never,
    totalCount: list.rows.length,
    truncated: list.rows.length > limit
  }))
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

describe.skipIf(process.env.ORCA_TEST_LONG_ARCHIVE !== '1' || process.platform === 'win32')(
  'long archive hooks over paired transport',
  () => {
    installRealWorkerThreadChildProcesses()

    // Two archive hooks can run serially and each sleeps for 125 seconds.
    it(
      'removes worktrees requested by mobile and paired desktop clients',
      { timeout: 310_000 },
      async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-paired-long-archive-')))
        cleanups.push(() => rmSync(root, { recursive: true, force: true }), closeTestStores)
        await loadWorktreeRemovalRecords(root)
        cleanups.push(closeWorktreeRemovalRecords)
        const repoPath = join(root, 'repo')
        const git = (args: string[]) => execFileSync('git', ['-C', repoPath, ...args])
        execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
        writeFileSync(
          join(repoPath, 'orca.yaml'),
          'archiveTimeoutSeconds: 150\nscripts:\n  archive: sleep 125 && touch ../"$(basename "$PWD").finished"\n'
        )
        git(['add', 'orca.yaml'])
        git([
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'fixture'
        ])
        for (const name of ['phone', 'desktop']) {
          git(['worktree', 'add', '-qb', name, join(root, name)])
        }
        const store = createSqliteTestStore(Store, { dataFile: join(root, 'state.json') })
        store.addRepo({
          id: 'repo',
          path: repoPath,
          displayName: 'Fixture',
          badgeColor: '',
          addedAt: 1
        })
        const provider = new LocalPtyProvider()
        const server = new OrcaRuntimeRpcServer({
          runtime: new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider }),
          userDataPath: root,
          enableWebSocket: true,
          wsPort: 0,
          methods: [...STATUS_METHODS, ...RUNTIME_CLIENT_CAPABILITY_METHODS, ...WORKTREE_METHODS]
        })
        await server.start()
        cleanups.push(() => server.stop())
        const pair = (scope: 'mobile' | 'runtime') => {
          const offer = server.createPairingOffer({ address: '127.0.0.1', scope, name: scope })
          if (!offer.available) {
            throw new Error('pairing unavailable')
          }
          return parsePairingCode(offer.pairingUrl)!
        }
        const phone = await connectApp(pair('mobile'))
        const desktop = new RemoteRuntimeSharedControlConnection(
          pairedRuntimeConnectionFromOffer(pair('runtime'))
        )
        cleanups.push(() => desktop.close())
        const [phoneReply, desktopReply] = await Promise.all([
          requestWorktreeRemove(
            phone,
            { worktreeId: `repo::${join(root, 'phone')}` },
            { runHooks: true }
          ),
          desktop.request(
            'worktree.rm',
            {
              worktree: `id:repo::${join(root, 'desktop')}`,
              runHooks: true,
              waitForBackgroundRemoval: true
            },
            worktreeRemovalReplyTimeoutMs(true)
          )
        ])
        expect(phoneReply).toEqual({ accepted: true })
        if (!desktopReply.ok) {
          throw new Error(JSON.stringify(desktopReply.error))
        }
        expect(desktopReply.result).toMatchObject({ removed: true, archiveHookRan: true })
        await vi.waitFor(
          () => {
            for (const name of ['phone', 'desktop']) {
              expect(existsSync(join(root, `${name}.finished`))).toBe(true)
              expect(existsSync(join(root, name))).toBe(false)
            }
          },
          { timeout: 10_000 }
        )
      }
    )
  }
)

// Each test starts a real desktop server, pairs a phone over an encrypted socket and moves a 10 MB list.
describe('a phone page listing a desktop with thousands of workspaces', { timeout: 60_000 }, () => {
  it('lists every workspace, and keeps reading changes on top of that list', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    // The whole list is larger than the app can hand its page in one reply.
    expect(Buffer.byteLength(JSON.stringify(list.rows))).toBeGreaterThan(
      MOBILE_BRIDGE_MAX_REPLY_BYTES
    )
    const page = await openPage(await connectApp(await startDesktop(list)))

    const catalog = await readWorktreeCatalogSnapshot(page, undefined)
    expect(catalog.worktrees).toHaveLength(WORKSPACES)
    // The desktop orders pinned and unread rows first, so the busiest workspace is found by id.
    const busiest = catalog.worktrees.find((row) => row.worktreeId === list.rows[7]!.worktreeId)
    expect(busiest?.agents).toHaveLength(940)

    list.rows = [...list.rows, ...inventedRows(WORKSPACES + 1).slice(-1)]
    const next = await readWorktreeCatalogSnapshot(page, catalog)
    expect(next.worktrees).toHaveLength(WORKSPACES + 1)
  })

  it('reads one consistent list when the list changes during the read', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    const app = await connectApp(await startDesktop(list))
    let partReads = 0
    const page = await openPage(
      appClientWith(app, (send) => (...args) => {
        if (args[0] === 'rpc.readStagedReply' && (partReads += 1) === 1) {
          list.rows = inventedRows(12)
        }
        return send(...args)
      })
    )

    const catalog = await readWorktreeCatalogSnapshot(page, undefined)
    expect(partReads).toBeGreaterThan(1)
    expect(catalog.worktrees).toHaveLength(WORKSPACES)

    expect((await readWorktreeCatalogSnapshot(page, catalog)).worktrees).toHaveLength(12)
  })

  it('fails a read whose connection drops part-way, and reads the list after reconnecting', async () => {
    const list = { rows: inventedRows(WORKSPACES) }
    const app = await connectApp(await startDesktop(list))
    let listRequests = 0
    let partReads = 0
    const page = await openPage(
      appClientWith(app, (send) => (...args) => {
        listRequests += args[0] === 'rpc.callInParts' ? 1 : 0
        const sent = send(...args)
        if (args[0] === 'rpc.readStagedReply' && (partReads += 1) === 2) {
          // The network drops under the part requests: they fail, and the desktop frees the kept reply.
          appSockets.at(-1)!.close()
        }
        return sent
      })
    )

    // The page does not ask again by itself: the list screen reads again once the app reconnects.
    await expect(readWorktreeCatalogSnapshot(page, undefined)).rejects.toThrow()
    expect(listRequests).toBe(1)
    await vi.waitFor(
      () => expect([appSockets.length > 1, app.getState()]).toEqual([true, 'connected']),
      { timeout: 20_000 }
    )
    expect((await readWorktreeCatalogSnapshot(page, undefined)).worktrees).toHaveLength(WORKSPACES)
  })

  it('falls back to the single request on a desktop that predates reading in parts', async () => {
    const list = { rows: inventedRows(40) }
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
    list.rows = inventedRows(WORKSPACES)
    await expect(readWorktreeCatalogSnapshot(page, undefined)).rejects.toMatchObject({
      code: 'reply-too-large'
    })
  })
})
