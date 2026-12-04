// A desktop with thousands of workspaces, read by the page a phone app hosts. Every hop is product
// code: the desktop's RPC server and catalog method, the app's encrypted connection, the app-to-page
// bridge with its fixed reply limit, and the page's own client.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The phone's native modules, named by path: this test sits outside the phone app's package.
const storage = new Map<string, string>()
vi.mock('../../../../../mobile/node_modules/@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))
vi.mock(
  '../../../../../mobile/node_modules/expo-crypto',
  () => import('../../../../../mobile/src/test-support/expo-crypto-node')
)

import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { MOBILE_BRIDGE_MAX_REPLY_BYTES } from '../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { STATUS_METHODS } from '../methods/host-management/status'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '../methods/client-events/runtime-client-capabilities'
import { WORKTREE_CATALOG_METHODS } from '../methods/workspaces/worktree-catalog-methods'
import { createStableLogicalRpcClient } from '../../../../../mobile/src/transport/connection/stable-logical-rpc-client'
import { connect } from '../../../../../mobile/src/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '../../../../../mobile/src/transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../../mobile/src/transport/rpc/rpc-wire-types'
import { readWorktreeCatalogSnapshot } from '../../../../../mobile/src/worktree/catalog/worktree-catalog-snapshot-client'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '../../../../../mobile/src/mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

type Row = Record<string, unknown>

// Invented rows at the size of a busy desktop: a third of the workspaces live on paired servers,
// and one long-lived workspace carries hundreds of agents.
function inventedRows(count: number): Row[] {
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

async function startDesktop(list: { rows: Row[] }) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-phone-page-catalog-'))
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'getWorktreePs').mockImplementation(async (limit = 200) => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- rows are opaque to every hop under test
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
  cleanups.push(() => {
    globalThis.WebSocket = RealWebSocket
    appSockets.length = 0
  })
  const session = connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64)
  const app: RpcClient = createStableLogicalRpcClient(session, 'lan')
  cleanups.push(() => app.close())
  await vi.waitFor(() => expect(app.getState()).toBe('connected'), { timeout: 20_000 })
  return app
}

type SendRequest = RpcClient['sendRequest']

/** The app's client with one request path replaced, for a desktop or a moment a test needs. */
function appClientWith(app: RpcClient, sendRequest: (send: SendRequest) => SendRequest): RpcClient {
  const replaced = sendRequest((...args) => app.sendRequest(...args))
  return new Proxy(app, {
    get: (target, property) => {
      if (property === 'sendRequest') {
        return replaced
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

/** The page the app hosts, joined to the app's client by the app's own bridge. */
async function openPage(app: RpcClient): Promise<RpcClient> {
  const pair = createBridgePortPair({ rpc: app })
  cleanups.push(() => disposeBridgePortPair(pair))
  await pair.flush()
  return pair.client
}

const WORKSPACES = 4_030

describe('a phone page listing a desktop with thousands of workspaces', () => {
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
  }, 120_000)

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
  }, 120_000)

  it('starts the read again when the connection drops part-way', async () => {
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

    const catalog = await readWorktreeCatalogSnapshot(page, undefined)
    expect(catalog.worktrees).toHaveLength(WORKSPACES)
    expect(listRequests).toBe(2)
    expect(appSockets.length).toBeGreaterThan(1)
  }, 120_000)

  it('falls back to the single request on a desktop that predates reading in parts', async () => {
    const list = { rows: inventedRows(40) }
    const app = await connectApp(await startDesktop(list))
    const asked: string[] = []
    // What a desktop without the method answers a phone.
    const message = "Method 'rpc.callInParts' is not available to mobile clients"
    const refusal: RpcResponse = { id: 'older', ok: false, error: { code: 'forbidden', message } }
    const page = await openPage(
      appClientWith(app, (send) => async (...args) => {
        asked.push(args[0])
        return args[0] === 'rpc.callInParts' ? refusal : send(...args)
      })
    )

    const catalog = await readWorktreeCatalogSnapshot(page, undefined)
    expect(catalog.worktrees).toHaveLength(40)
    expect(asked).toEqual(['rpc.callInParts', 'worktree.ps'])

    // The same desktop with the large list fails as before: the app joins the reply and cannot hand it over.
    list.rows = inventedRows(WORKSPACES)
    await expect(readWorktreeCatalogSnapshot(page, undefined)).rejects.toMatchObject({
      code: 'reply-too-large'
    })
  }, 120_000)
})
