// Normal paired-server connect, getStatus, call and subscribe stay byte-identical with the
// teammate-view host installed and an active view stream open alongside the paired connection.
import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  registerRuntimeEnvironmentConnectivityHandlers,
  registerRuntimeEnvironmentPassiveHandlers
} from '../connectivity/runtime-environment-connectivity-handlers'
import { registerRuntimeEnvironmentSubscriptionHandlers } from '../subscriptions/runtime-environment-subscription-handlers'
import {
  closeRemoteRuntimeRequestConnection,
  getRemoteRuntimeSharedControlDiagnostics
} from '../connections/runtime-environment-request-connections'
import { setTeammateViewHost } from './teammate-view-channel'
import { subscribeRuntimeEnvironmentFromPreload } from '../../../../preload/runtime/runtime-environment-subscriptions'
import { addEnvironmentFromPairingCode } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../../runtime/rpc/methods/pairing/pairing'
import { ticks } from '../../../runtime/rpc/testing/one-link-burst-streams.test-fixtures'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import {
  authorityProfile,
  openAuthorityRuntime
} from '../../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

type WindowContentsRef = Pick<WebContents, 'id'>

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
const windowByContents = vi.hoisted(
  () => new WeakMap<WindowContentsRef, { webContents: WindowContentsRef }>()
)
vi.mock('electron', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      listeners.set(channel, listener),
    removeAllListeners: (channel: string) => listeners.delete(channel)
  },
  BrowserWindow: {
    fromWebContents: (contents: WindowContentsRef) => windowByContents.get(contents) ?? null
  }
}))

const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})
type Response = z.infer<typeof Response>

afterEach(async () => {
  setTeammateViewHost(null)
  await settleTeammateRig()
})

function hostWindow() {
  const heard = new EventEmitter()
  const mainFrame = { frameToken: randomUUID() }
  const contents = Object.assign(new EventEmitter(), {
    id: Math.floor(Math.random() * 1e6),
    mainFrame,
    getType: () => 'window',
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string, payload: unknown) => heard.emit(channel, {}, payload)
  })
  windowByContents.set(contents, { webContents: contents })
  const event = { sender: contents, senderFrame: mainFrame }
  const ipc: Parameters<typeof subscribeRuntimeEnvironmentFromPreload>[0] = {
    invoke: async (channel, args) => handlers.get(channel)!(event, args),
    send: (channel, args) => listeners.get(channel)!(event, args),
    on: (channel, listener) => void heard.on(channel, listener),
    removeListener: (channel, listener) => void heard.removeListener(channel, listener)
  }
  return { event, ipc }
}

it('leaves normal paired-server connect, getStatus, call and subscribe byte-identical', async () => {
  const serverDataPath = mkdtempSync(join(tmpdir(), 'paired-parity-server-'))
  const clientDataPath = mkdtempSync(join(tmpdir(), 'paired-parity-client-'))
  const pairedRuntime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime: pairedRuntime,
    userDataPath: serverDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...PAIRING_METHODS, ticks]
  })
  let environmentId = ''
  try {
    await server.start()
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Paired Desk'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    const environment = await addEnvironmentFromPairingCode(clientDataPath, {
      name: 'Paired Desk',
      pairingCode: offer.pairingUrl
    })
    environmentId = environment.id
    registerRuntimeEnvironmentConnectivityHandlers({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connect/getStatus/call/subscribe do not read store.
      store: {} as never,
      getUserDataPath: () => clientDataPath,
      invalidateTransport: () => {}
    })
    registerRuntimeEnvironmentPassiveHandlers(() => clientDataPath)
    registerRuntimeEnvironmentSubscriptionHandlers({
      getUserDataPath: () => clientDataPath,
      remoteRuntimeSubscriptions: new Map(),
      pendingSubscriptions: new Map(),
      recordLayoutFrame: () => {}
    })
    const normalize = (value: unknown): string =>
      JSON.stringify(value, (key, entry) =>
        key === 'id' ||
        key === 'uptimeMs' ||
        key === 'lastConnectedAt' ||
        key === 'lastRttMs' ||
        // Live RAM, load and disk of the host, sampled on each read.
        key === 'hostResources'
          ? '<dynamic>'
          : entry
      )
    const exercisePaired = async () => {
      closeRemoteRuntimeRequestConnection(environmentId)
      const at = hostWindow()
      const connected = Response.parse(
        await handlers.get('runtimeEnvironments:connect')!(at.event, { selector: environmentId })
      )
      // The async account declaration can start between observing an idle link and taking its snapshot.
      const idle = z.object({ state: z.literal('ready'), pendingRequestCount: z.literal(0) })
      const idleStatus = z.object({ remoteControl: idle })
      const status = await vi.waitUntil(
        async () => {
          if (!idle.safeParse(getRemoteRuntimeSharedControlDiagnostics(environmentId)).success) {
            return undefined
          }
          const snapshot = Response.parse(
            await handlers.get('runtimeEnvironments:getStatus')!(at.event, {
              selector: environmentId,
              force: true
            })
          )
          return !snapshot.ok || idleStatus.safeParse(snapshot.result).success
            ? snapshot
            : undefined
        },
        { timeout: 10_000 }
      )
      const called = Response.parse(
        await handlers.get('runtimeEnvironments:call')!(at.event, {
          selector: environmentId,
          method: 'status.get'
        })
      )
      const frames: Response[] = []
      const sub = await subscribeRuntimeEnvironmentFromPreload(
        at.ipc,
        { selector: environmentId, method: 'test.ticks', params: null },
        { onResponse: (response) => frames.push(response) }
      )
      await vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
      sub.unsubscribe()
      return { connected, status, called, frames: frames.slice(0, 2) }
    }

    // Baseline with no view host installed.
    setTeammateViewHost(null)
    const baseline = await exercisePaired()
    expect(baseline.connected).toMatchObject({
      ok: true,
      result: { runtimeId: pairedRuntime.getRuntimeId() }
    })
    expect(baseline.status).toMatchObject({
      ok: true,
      result: { runtimeId: pairedRuntime.getRuntimeId() }
    })
    expect(baseline.called).toMatchObject({
      ok: true,
      result: { runtimeId: pairedRuntime.getRuntimeId() }
    })
    expect(baseline.frames.length).toBeGreaterThanOrEqual(2)

    // With a live teammate view host and open view stream active alongside the paired server.
    const r = await rig()
    setTeammateViewHost({
      runtime: r.runtime,
      dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
    })
    const K = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE })
    const viewWindow = hostWindow()
    const viewFrames: Response[] = []
    const viewSub = await subscribeRuntimeEnvironmentFromPreload(
      viewWindow.ipc,
      {
        selector: `teammate-view:${K}`,
        method: 'session.tabs.subscribe',
        params: { worktree: `id:${K}` }
      },
      { onResponse: (response) => viewFrames.push(response) }
    )
    await vi.waitFor(() => expect(viewFrames[0]).toMatchObject({ ok: true }))

    const withViewHost = await exercisePaired()
    viewSub.unsubscribe()

    expect(normalize(withViewHost.connected)).toBe(normalize(baseline.connected))
    expect(normalize(withViewHost.status)).toBe(normalize(baseline.status))
    expect(normalize(withViewHost.called)).toBe(normalize(baseline.called))
    expect(normalize(withViewHost.frames)).toBe(normalize(baseline.frames))
  } finally {
    if (environmentId) {
      closeRemoteRuntimeRequestConnection(environmentId)
    }
    await server.stop().catch(() => {})
    rmSync(serverDataPath, { recursive: true, force: true })
    rmSync(clientDataPath, { recursive: true, force: true })
  }
})

it('reads git.diff on a regular folder workspace over a paired server connection', async () => {
  const serverDataPath = mkdtempSync(join(tmpdir(), 'paired-folder-git-server-'))
  const clientDataPath = mkdtempSync(join(tmpdir(), 'paired-folder-git-client-'))
  const folderPath = mkdtempSync(join(tmpdir(), 'paired-folder-git-repo-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', folderPath, ...args], { stdio: 'ignore' })
  writeFileSync(join(folderPath, 'readme.md'), 'before\n')
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init')
  writeFileSync(join(folderPath, 'readme.md'), 'after-paired-folder\n')

  const opened = await openAuthorityRuntime(await authorityProfile([]))
  const folder = opened.profile.createFolderWorkspace({
    projectGroupId: opened.groupId,
    folderPath,
    name: 'Server Folder',
    connectionId: null
  })
  const server = new OrcaRuntimeRpcServer({
    runtime: opened.runtime,
    userDataPath: serverDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  let environmentId = ''
  try {
    await server.start()
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Server Folder Host'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    const environment = await addEnvironmentFromPairingCode(clientDataPath, {
      name: 'Server Folder Host',
      pairingCode: offer.pairingUrl
    })
    environmentId = environment.id
    registerRuntimeEnvironmentConnectivityHandlers({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: call does not read store.
      store: {} as never,
      getUserDataPath: () => clientDataPath,
      invalidateTransport: () => {}
    })
    registerRuntimeEnvironmentPassiveHandlers(() => clientDataPath)

    const at = hostWindow()
    const diff = Response.parse(
      await handlers.get('runtimeEnvironments:call')!(at.event, {
        selector: environmentId,
        method: 'git.diff',
        params: {
          worktree: `id:${folderWorkspaceKey(folder.id)}`,
          filePath: 'readme.md',
          staged: false
        }
      })
    )
    expect(diff, JSON.stringify(diff)).toMatchObject({ ok: true })
    expect(JSON.stringify(diff.result)).toContain('after-paired-folder')
  } finally {
    if (environmentId) {
      closeRemoteRuntimeRequestConnection(environmentId)
    }
    await server.stop().catch(() => {})
    rmSync(serverDataPath, { recursive: true, force: true })
    rmSync(clientDataPath, { recursive: true, force: true })
    rmSync(folderPath, { recursive: true, force: true })
  }
})
