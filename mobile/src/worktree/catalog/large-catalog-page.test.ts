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
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { WORKTREE_CATALOG_METHODS } from '@orca/test-host/main/runtime/rpc/methods/workspaces/worktree-catalog-methods'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import type { RpcClient } from '@orca/test-mobile/transport/rpc/rpc-client-contract'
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
  vi.spyOn(runtime.parts.overview, 'getWorktreePs').mockImplementation(async (limit = 200) => ({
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

// Each test starts a real desktop server, pairs a phone over an encrypted socket and moves a 10 MB list.
describe('a phone page listing a desktop with thousands of workspaces', { timeout: 60_000 }, () => {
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
})
