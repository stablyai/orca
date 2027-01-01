// The host's own window views a teammate's workspace as one more device of theirs, over the window's
// environment channel: the real IPC handlers and preload protocol, dispatcher, runtime, chat host and
// store. Its acts land in their list as the owner's; viewing alone changes nothing anyone reads.
import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isAppWindowDocument,
  isFullTrustDocument,
  isHostWindowDocument
} from '../host-window-document'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import {
  registerRuntimeEnvironmentConnectivityHandlers,
  registerRuntimeEnvironmentPassiveHandlers
} from '../connectivity/runtime-environment-connectivity-handlers'
import { invokeServerCall } from '../../../backend/backend-server-calls'
import { installBackendServerCalls } from '../../runtime-client/backend-server-calls'
import { installDesktopServerCalls } from '../../../runtime/environments/requests/desktop-server-calls'
import { setTeammateViewHost } from '../../../runtime/environments/teammate-view/teammate-view-channel'
import { setSharedHostsOwner } from '../../../bots/shared-with-me/runtime-environment-shared-hosts'
import { SharedBotHeldUploads } from '../../../bots/shared-with-me/shared-bot-held-uploads'
import { SharedBotHosts } from '../../../bots/shared-with-me/shared-bot-hosts'
import { saveClipboardImageBufferInRuntime } from '../../../window/clipboard/clipboard-runtime-image-upload'
import {
  registerRuntimeEnvironmentHandlers,
  registerRuntimeEnvironmentSubscriptionHandlers
} from '../runtime-environments'
import { noteRuntimeEnvironmentTransportPublished } from '../../../runtime/environments/connections/runtime-environment-transport-publication'
import { closePairedRuntimeBrowserClientHostEnvironment } from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'
import { clientHostRouteIdentities } from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { NO_SHARED_HOSTS, setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import { subscribeRuntimeEnvironmentFromPreload } from '../../../../preload/runtime/runtime-environment-subscriptions'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  OTHER,
  rig,
  settleTeammateRig,
  SHARED,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '#shared/remote-runtime/pairing/paired-teammate-views'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { structuredAgentSessionCreateParams } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { structuredAgentSessionCreateFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { typedByOf } from '../../../runtime/rpc/callers/rpc-caller-typed-by'
import { storedMessageBody } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { botMessageTypist } from '../../../bots/turns/bot-typed-in-orca'
import { ownerDeviceViewCaller } from '../../../bots/team-share/teammate-view-caller'
import { AGENT_SESSION_ATTACHMENT_CHUNK_BYTES } from '#shared/agent-session/agent-session-attachments'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { uploadPasteToAgentSessionAttachments } from '../../agent-attachments/agent-session-attachment-upload'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

type WindowContentsRef = Pick<WebContents, 'id'>

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
const windowByContents = vi.hoisted(
  () => new WeakMap<WindowContentsRef, { webContents: WindowContentsRef }>()
)
vi.mock('electron', () => ({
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

type Rig = Awaited<ReturnType<typeof rig>>
const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})
type Response = z.infer<typeof Response>

afterEach(async () => {
  resetAppWindowRegistryForTests()
  clearPairedTeammateViews()
  setTeammateViewHost(null)
  setRuntimeBrowserCommandsFactory(null)
  installDesktopServerCalls(undefined)
  await settleTeammateRig()
})

/** A window's document, as main sees its invokes and the preload hears its events. */
function window(
  options: {
    isWindow?: boolean
    attachedView?: boolean
    type?: string
    subframe?: boolean
    nullSenderFrame?: boolean
    nullBothFrames?: boolean
    destroyed?: boolean
    appWindow?: AppWindowKind
  } = {}
) {
  const heard = new EventEmitter()
  const mainFrame = options.nullBothFrames ? null : { frameToken: randomUUID() }
  const contents = Object.assign(new EventEmitter(), {
    id: Math.floor(Math.random() * 1e6),
    mainFrame,
    getType: () => options.type ?? 'window',
    isDestroyed: () => options.destroyed === true,
    isCrashed: () => false,
    send: (channel: string, payload: unknown) => heard.emit(channel, {}, payload)
  })
  if (options.attachedView) {
    // An attached WebContentsView resolves to its parent BrowserWindow, whose webContents is different.
    windowByContents.set(contents, { webContents: { id: -1 } })
  } else if (options.isWindow !== false) {
    windowByContents.set(contents, { webContents: contents })
  }
  if (options.appWindow) {
    const appWindow = Object.assign(new EventEmitter(), {
      webContents: contents,
      isDestroyed: () => false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only webContents, isDestroyed and the emitter methods.
    registerAppWindow(appWindow as unknown as BrowserWindow, {
      kind: options.appWindow,
      restore: 'none'
    })
  }
  const event = {
    sender: contents,
    senderFrame:
      options.nullSenderFrame || options.nullBothFrames
        ? null
        : options.subframe
          ? { frameToken: randomUUID() }
          : mainFrame
  }
  const ipc: Parameters<typeof subscribeRuntimeEnvironmentFromPreload>[0] = {
    invoke: async (channel, args) => handlers.get(channel)!(event, args),
    send: (channel, args) => listeners.get(channel)!(event, args),
    on: (channel, listener) => void heard.on(channel, listener),
    removeListener: (channel, listener) => void heard.removeListener(channel, listener)
  }
  return { event, ipc }
}

/** The channel installed as the window's runtime handlers install it, and one view on it. */
function openView(r: Rig, teammate: { botId: string; accountId: string } = TEAMMATE) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'teammate-view-'))
  const invalidated: string[] = []
  const host = { ipc: ipcMain, isHostWindowDocument, isFullTrustDocument, isAppWindowDocument }
  registerRuntimeEnvironmentConnectivityHandlers(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view and paired tests here do not invoke store-backed list/remove handlers.
      store: {} as never,
      getUserDataPath: () => userDataPath,
      invalidateTransport: (environmentId) => void invalidated.push(environmentId)
    },
    host
  )
  registerRuntimeEnvironmentPassiveHandlers(host, () => userDataPath)
  const remoteRuntimeSubscriptions = new Map()
  registerRuntimeEnvironmentSubscriptionHandlers({
    getUserDataPath: () => userDataPath,
    remoteRuntimeSubscriptions,
    pendingSubscriptions: new Map(),
    recordLayoutFrame: () => {}
  })
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const K = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...teammate })
  const selector = `teammate-view:${K}`
  const at = window()
  const call = async (method: string, params?: unknown, from = at) =>
    Response.parse(
      await handlers.get('runtimeEnvironments:call')!(from.event, { selector, method, params })
    )
  const subscribe = async (
    method: string,
    params: unknown,
    onBinary?: (bytes: Uint8Array) => void,
    from = at
  ) => {
    const frames: Response[] = []
    let closed = false
    const handle = await subscribeRuntimeEnvironmentFromPreload(
      from.ipc,
      { selector, method, params },
      {
        onResponse: (response) => frames.push(response),
        onBinary,
        onClose: () => {
          closed = true
        }
      }
    )
    return { frames, handle, closed: () => closed }
  }
  return {
    K,
    selector,
    worktree: `id:${K}`,
    call,
    subscribe,
    remoteRuntimeSubscriptions,
    invalidated
  }
}

it('opens no view for a stranger, a declined share, an agent hosted elsewhere or a caller that is no window, and ends one with its share', async () => {
  const r = await rig()
  const view = openView(r)
  const refused = { ok: false, error: { message: 'unknown_tab_list_person' } }
  const viewOf = (teammate: { botId: string; accountId: string }) =>
    openView(r, teammate).call('session.tabs.list', { worktree: `id:${r.workspace}` })

  expect(await viewOf({ botId: TEAMMATE.botId, accountId: 'usr_stranger' })).toMatchObject(refused)
  expect(await viewOf({ botId: 'agent-elsewhere', accountId: TEAMMATE.accountId })).toMatchObject(
    refused
  )
  for (const [label, from, currentDocument] of [
    ['non-window', window({ isWindow: false }), true],
    ['attached WebContentsView', window({ attachedView: true }), true],
    ['embedded webview', window({ type: 'webview' }), true],
    ['subframe', window({ subframe: true }), false],
    ['null senderFrame', window({ nullSenderFrame: true }), false],
    ['null senderFrame and mainFrame', window({ nullBothFrames: true }), false],
    ['destroyed sender', window({ destroyed: true }), false]
  ] as const) {
    expect(await view.call('status.get', undefined, from), label).toMatchObject(refused)
    expect(
      await handlers.get('runtimeEnvironments:getStatus')!(from.event, {
        selector: view.selector
      }),
      label
    ).toMatchObject(refused)
    expect(
      await handlers.get('runtimeEnvironments:connect')!(from.event, {
        selector: view.selector
      }),
      label
    ).toMatchObject(refused)
    const denied = await view.subscribe(
      'session.tabs.subscribe',
      { worktree: view.worktree },
      undefined,
      from
    )
    expect(view.remoteRuntimeSubscriptions.size, label).toBe(0)
    if (currentDocument) {
      expect(denied.frames, label).toMatchObject([refused])
      expect(denied.closed(), label).toBe(true)
    } else {
      expect(denied.frames, label).toEqual([])
    }
  }
  // A window's own status read and Connect of the view answer as its device's status.get.
  expect(
    await handlers.get('runtimeEnvironments:getStatus')!(window().event, {
      selector: view.selector
    })
  ).toMatchObject({ ok: true, result: { deviceScope: 'runtime' } })
  expect(
    await handlers.get('runtimeEnvironments:connect')!(window().event, {
      selector: view.selector
    })
  ).toMatchObject({ ok: true, result: { deviceScope: 'runtime' } })
  // Any other host goes the paired path, as before. The Space window deletes paired worktrees this way.
  const pairedCall = { selector: 'env-unknown', method: 'status.get' }
  for (const appWindow of ['main', 'space'] as const) {
    await expect(
      handlers.get('runtimeEnvironments:call')!(window({ appWindow }).event, pairedCall)
    ).rejects.toThrow('Unknown environment')
  }
  await expect(
    handlers.get('runtimeEnvironments:call')!(window().event, pairedCall)
  ).rejects.toThrow('requires an Orca window')

  const open = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
  await vi.waitFor(() => expect(open.frames[0]).toMatchObject({ ok: true }), { timeout: 10_000 })
  const declined = SHARED.shares.map((share) =>
    share.accountId === TEAMMATE.accountId ? { ...share, declinedAt: 2 } : share
  )
  await r.runtime.parts.bots.records.update(TEAMMATE.botId, () => ({ shares: declined }))

  expect(open.closed()).toBe(true)
  expect(await view.call('session.tabs.list', { worktree: view.worktree })).toMatchObject(refused)
  const late = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
  expect(late.frames).toMatchObject([refused])
  expect(late.closed()).toBe(true)
  // Another teammate's view stands on their own share.
  expect(await viewOf(OTHER)).toMatchObject({ ok: true })
})

it('refuses a view whose paired server was removed, so its window leaves it', async () => {
  const view = openView(await rig())
  bindPairedTeammateView(view.K, 'env-removed')

  const gone = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })

  expect(gone.frames).toMatchObject([{ ok: false, error: { message: 'unknown_tab_list_person' } }])
  expect(gone.closed()).toBe(true)
})

it('keeps a view through a dropped server, and refuses it once the user disconnects that server', async () => {
  const view = openView(await rig())
  const main = window({ appWindow: 'main' })
  const space = window({ appWindow: 'space' })
  const invoke = (channel: string, args: unknown, from = main) =>
    handlers.get(`runtimeEnvironments:${channel}`)!(from.event, args)
  const added = z.object({ environment: z.object({ id: z.string() }) }).parse(
    await invoke('addFromPairingCode', {
      name: 'Server',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:1',
        publicKeyB64: Buffer.alloc(32).toString('base64'),
        deviceToken: 'fixture'
      })
    })
  )
  const server = added.environment.id
  bindPairedTeammateView(view.K, server)
  const subscribe = () => view.subscribe('session.tabs.subscribe', { worktree: view.worktree })

  await expect(subscribe()).rejects.toThrow()

  await expect(invoke('disconnect', { selector: server }, space)).rejects.toThrow(
    'requires a full Orca window'
  )
  expect(view.invalidated).toEqual([])
  await invoke('disconnect', { selector: server })
  expect(view.invalidated).toEqual([server, view.selector])
  const gone = await subscribe()
  expect(gone.frames).toMatchObject([{ ok: false, error: { message: 'unknown_tab_list_person' } }])
  expect(gone.closed()).toBe(true)
})

it('keeps a view this computer answers, and its browser host, when removed servers are cleaned up', async () => {
  const r = await rig()
  const view = openView(r)
  setSharedHosts(NO_SHARED_HOSTS)
  await registerRuntimeEnvironmentHandlers(r.profile, () => null)
  const open = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
  await vi.waitFor(() => expect(open.frames[0]).toMatchObject({ ok: true }), { timeout: 10_000 })
  const removed = 'removed-server'
  onTestFinished(async () => {
    await closePairedRuntimeBrowserClientHostEnvironment(view.selector)
    setSharedHosts(null)
  })
  for (const held of [view.selector, removed]) {
    clientHostRouteIdentities.set(held, {
      authorityConnectionIdentity: held,
      pairingAuthorityConnectionIdentity: held,
      legacyAuthorityConnectionIdentity: held,
      executionHostIdentity: held,
      legacyExecutionHostIdentity: held,
      orcaProfileId: 'profile',
      storageScope: held
    })
  }

  noteRuntimeEnvironmentTransportPublished(removed)
  await vi.waitFor(() => expect(clientHostRouteIdentities.has(removed)).toBe(false))

  expect(open.closed()).toBe(false)
  expect(clientHostRouteIdentities.has(view.selector)).toBe(true)

  // The same view reached through a paired server goes with that server.
  bindPairedTeammateView(view.K, removed)
  noteRuntimeEnvironmentTransportPublished(removed)
  await vi.waitFor(() => expect(clientHostRouteIdentities.has(view.selector)).toBe(false))
})

const backendPort = (port: MessagePort): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage(listener) {
    port.on('message', listener)
    return () => port.off('message', listener)
  },
  onClose(listener) {
    port.on('close', listener)
    return () => port.off('close', listener)
  },
  close: () => port.close()
})

it('stores a file attached in a viewed chat through its window only', async () => {
  const r = await rig()
  const view = openView(r)
  const root = mkdtempSync(join(tmpdir(), 'teammate-view-attachments-'))
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  setAgentSessionAttachmentStore(store)
  onTestFinished(() => setAgentSessionAttachmentStore(null))
  const target = {
    sessionId: randomUUID(),
    expectedEnvironmentRuntimeId: r.runtime.parts.host.getRuntimeId(),
    pipelinedChunks: true,
    streamedUpload: true
  }
  const bytes = Buffer.alloc(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES + 7, 3)
  const upload = (fromWindow: boolean) =>
    uploadPasteToAgentSessionAttachments(
      target,
      view.selector,
      root,
      fromWindow,
      bytes,
      'notes.txt'
    )

  expect(readFileSync(await upload(true)).equals(bytes)).toBe(true)
  await expect(upload(false)).rejects.toThrow('unknown_tab_list_person')

  // Backend mode: the desktop only carries the calls and its window check to the core.
  const channel = new MessageChannel()
  const desktop = new BackendPortRpc(backendPort(channel.port1), 'desktop', async () => null)
  const core: BackendPortRpc = new BackendPortRpc(
    backendPort(channel.port2),
    'core',
    (_method, params, signal) => invokeServerCall(root, core, params, signal, 'core')
  )
  onTestFinished(() => {
    desktop.close()
    core.close()
  })
  const call = desktop.call.bind(desktop)
  installBackendServerCalls(
    { callRuntimeControl: call, readRuntimeControl: call },
    async () => null
  )
  expect(readFileSync(await upload(true)).equals(bytes)).toBe(true)
  await expect(upload(false)).rejects.toThrow('unknown_tab_list_person')
  core.close()
  await expect(upload(true)).rejects.toThrow()
})

it('routes shared-bot and non-local view pastes via backend with window checks', async () => {
  const r = await rig()
  const view = openView(r)
  const root = mkdtempSync(join(tmpdir(), 'shared-bot-backend-attachments-'))
  const sharedEnv = 'shared-bot-share-1'
  const needWindow = 'Calling a paired server requires an Orca window.'
  const heldUploads = new SharedBotHeldUploads()
  const sharedService = new SharedBotHosts({
    userDataPath: root,
    account: () => null,
    cloud: () => null,
    publish: () => undefined
  })
  let sharedCalls = 0
  setSharedHostsOwner({
    refresh: () => sharedService.refresh(),
    stop: () => sharedService.stop(),
    ready: () => sharedService.ready(),
    settled: () => sharedService.settled(),
    phones: sharedService.phones,
    endedAnswer: async () => null,
    noteAnswer: () => undefined,
    answerHere: async (environmentId, method, params) => {
      if (environmentId !== sharedEnv) {
        return null
      }
      sharedCalls += 1
      return heldUploads.call(method, params, 'Owner')
    }
  })
  const coreMethods: string[] = []
  const channel = new MessageChannel()
  const desktop = new BackendPortRpc(backendPort(channel.port1), 'desktop', async () => null)
  const core: BackendPortRpc = new BackendPortRpc(
    backendPort(channel.port2),
    'core',
    (_method, params, signal) => {
      if (
        typeof params === 'object' &&
        params !== null &&
        'method' in params &&
        typeof params.method === 'string'
      ) {
        coreMethods.push(params.method)
      }
      return invokeServerCall(root, core, params, signal, 'core')
    }
  )
  onTestFinished(() => {
    sharedService.stop()
    setSharedHostsOwner(null)
    desktop.close()
    core.close()
  })
  const call = desktop.call.bind(desktop)
  installBackendServerCalls(
    { callRuntimeControl: call, readRuntimeControl: call },
    async () => null
  )
  const target = {
    sessionId: randomUUID(),
    expectedEnvironmentRuntimeId: sharedEnv,
    pipelinedChunks: true,
    streamedUpload: true
  }
  const bytes = Buffer.alloc(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES + 7, 5)
  const png = Buffer.from('png')
  const uploadShared = (fromWindow: boolean) =>
    uploadPasteToAgentSessionAttachments(target, sharedEnv, root, fromWindow, bytes, 'paste.txt')
  const uploadView = (fromWindow: boolean) =>
    uploadPasteToAgentSessionAttachments(target, view.selector, root, fromWindow, bytes, 'a.txt')
  const uploadImg = (selector: string, fromWindow: boolean) =>
    saveClipboardImageBufferInRuntime(root, selector, fromWindow, png)

  const storedPath = await uploadShared(true)
  const kept = heldUploads.read(storedPath)
  expect(kept).not.toBeNull()
  expect(Buffer.from(kept!.contentBase64, 'base64').equals(bytes)).toBe(true)
  expect(coreMethods).toEqual([
    'agentSessionAttachment.uploadStart',
    'agentSessionAttachment.uploadAppend',
    'agentSessionAttachment.uploadAppend',
    'agentSessionAttachment.uploadCommit'
  ])

  await expect(uploadShared(false)).rejects.toThrow(needWindow)
  await expect(uploadImg(sharedEnv, false)).rejects.toThrow(needWindow)
  expect(sharedCalls).toBe(4)

  // Non-local teammate view (paired server): window check still blocks non-window callers.
  bindPairedTeammateView(view.K, 'paired-server-1')
  await expect(uploadView(false)).rejects.toThrow('unknown_tab_list_person')
  await expect(uploadImg(view.selector, false)).rejects.toThrow('unknown_tab_list_person')

  core.close()
  await expect(uploadShared(true)).rejects.toThrow()

  // Direct mode preserves the same window trust boundary for non-local views and shared hosts.
  installDesktopServerCalls(undefined)
  await expect(uploadView(false)).rejects.toThrow('unknown_tab_list_person')
  await expect(uploadImg(sharedEnv, false)).rejects.toThrow(needWindow)
})

it('still knows, on a bot with a team, who typed a message once they lost the bot', () => {
  const typedOn = (team: boolean) => {
    const claim = { id: TEAMMATE.accountId, name: 'Lea' }
    const teamOf = () =>
      team
        ? { key: 't1', orgId: 'acme', teamName: 'Acme', ownerId: 'maya', readAt: 1, people: [] }
        : undefined
    const typedBy = typedByOf({
      caller: { kind: 'paired-device', deviceId: 'd1' },
      callerScope: { kind: 'bot-share', ...TEAMMATE },
      runtime: {
        parts: {
          host: { pairedDeviceAccount: () => claim },
          bots: { records: { shareRoles: { teamOf } } }
        }
      }
    })
    // As read back after a restart.
    const saved = storedMessageBody.parse({ kind: 'message', role: 'user', blocks: [], typedBy })
    return botMessageTypist({ shares: [] }, saved.typedBy)
  }
  expect(typedOn(true)).toMatchObject({ kind: 'person', userId: TEAMMATE.accountId })
  expect(typedOn(false)).toBeNull()
})

it('stamps what the owner types in a teammate’s workspace as his own', () => {
  const view = {
    caller: { kind: 'paired-device' as const, deviceId: 'owner-view:k' },
    callerScope: { kind: 'bot-share' as const, ...TEAMMATE, viewedBy: 'owner' as const },
    runtime: { parts: { host: { pairedDeviceAccount: () => null }, bots: {} } }
  }
  const typedBy = typedByOf(view)

  expect(typedBy).toEqual({ by: 'host' })
  expect(botMessageTypist(SHARED, typedBy)).toBe('owner')
  // His paired device's view keeps its device, so it never reads as typed at this computer.
  const agent = { ...SHARED, id: TEAMMATE.botId, folderWorkspaceId: randomUUID() }
  const viewer = ownerDeviceViewCaller('owner-laptop', TEAMMATE, [agent])!
  const fromDevice = typedByOf({
    caller: { kind: 'paired-device', deviceId: viewer.pairedDeviceId },
    callerScope: viewer.callerScope,
    runtime: { parts: { host: { pairedDeviceAccount: () => null }, bots: {} } }
  })
  expect(fromDevice).toEqual({ by: 'device', deviceId: 'owner-laptop', own: true })
  expect(botMessageTypist(SHARED, fromDevice)).toBe('owner')
  // Their own device still types as them.
  expect(typedByOf({ ...view, callerScope: { kind: 'bot-share', ...TEAMMATE } })).toEqual({
    by: 'device',
    deviceId: 'owner-view:k'
  })
})

it('refuses mismatched or Home-keyed create/attach fingerprints and accepts K-keyed attach fingerprints', async () => {
  const r = await rig()
  const view = openView(r)
  const mismatch = {
    ok: true,
    result: {
      ok: false,
      refusal: {
        code: 'agent_session_operation_conflict',
        details: { reason: 'fingerprintMismatch' }
      }
    }
  }

  // A Home-keyed digest on a K-keyed create payload is rejected, as is a tampered digest.
  const badCreateId = randomUUID()
  const createPayload = structuredAgentSessionCreateParams({
    sessionId: badCreateId,
    worktree: view.worktree,
    agent: 'codex',
    randomUuid: randomUUID
  })
  const homeSignedCreate = {
    ...createPayload,
    envelope: {
      ...createPayload.envelope,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId: badCreateId,
        worktree: `id:${r.workspace}`,
        agent: 'codex'
      })
    }
  }
  expect(await view.call('agentSession.create', homeSignedCreate)).toMatchObject(mismatch)
  expect(
    await view.call('agentSession.create', {
      ...createPayload,
      envelope: { ...createPayload.envelope, payloadFingerprint: '0'.repeat(64) }
    })
  ).toMatchObject(mismatch)

  // Attach-shaped ensure with a K-keyed location.workspaceId re-signs a valid K-keyed digest,
  // and refuses a Home-keyed or tampered digest.
  const makeAttach = (workspaceForHash: string) => {
    const sessionId = randomUUID()
    const executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
    const base = {
      envelope: {
        sessionId,
        clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location: {
        executionHostId,
        wslDistro: null,
        workspaceId: view.K,
        workspaceKind: 'folder' as const
      },
      provider: 'codex' as const,
      agent: 'codex' as const,
      accountHome: { variable: 'CODEX_HOME' as const, path: '/tmp/codex-home' },
      runtimeKind: 'native' as const,
      providerHandle: { kind: 'codex' as const, threadId: `thread-${sessionId}` }
    }
    const payloadFingerprint = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId,
      fields: attachFingerprintFields({
        ...base,
        location: { ...base.location, workspaceId: workspaceForHash }
      })
    })
    return { ...base, envelope: { ...base.envelope, payloadFingerprint } }
  }

  const validAttach = await view.call('agentSession.ensure', makeAttach(view.K))
  // Re-signed K-keyed attach passes fingerprint admission and reaches provider startup (not fingerprintMismatch).
  expect(validAttach, JSON.stringify(validAttach)).not.toMatchObject(mismatch)
  expect(validAttach, JSON.stringify(validAttach)).toMatchObject({
    ok: true,
    result: { ok: false, refusal: { details: { ownerVerdict: 'exited' } } }
  })
  expect(await view.call('agentSession.ensure', makeAttach(r.workspace))).toMatchObject(mismatch)
  const tamperedAttach = makeAttach(view.K)
  expect(
    await view.call('agentSession.ensure', {
      ...tamperedAttach,
      envelope: { ...tamperedAttach.envelope, payloadFingerprint: 'f'.repeat(64) }
    })
  ).toMatchObject(mismatch)
})
