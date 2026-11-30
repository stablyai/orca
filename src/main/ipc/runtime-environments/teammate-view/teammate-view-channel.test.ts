// The host's own window views a teammate's workspace as one more device of theirs, over the window's
// environment channel: the real IPC handlers and preload protocol, dispatcher, runtime, chat host and
// store. Its acts land in their list as the owner's; viewing alone changes nothing anyone reads.
import { EventEmitter } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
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
import { setTeammateViewHost } from './teammate-view-channel'
import { linkTeammateView } from './teammate-view-browser-host'
import { PairedRuntimeBrowserHostLease } from '../../../browser/client-hosts/leases/paired-runtime-browser-host-lease'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { subscribeRuntimeEnvironmentFromPreload } from '../../../../preload/runtime/runtime-environment-subscriptions'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { ALL_RPC_METHODS } from '../../../runtime/rpc/methods/rpc-method-registry'
import {
  O,
  OTHER,
  rig,
  settleTeammateRig,
  SHARED,
  stubUserData,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import { startTerminalsOnTheHost } from '../../../bots/team-share/teammate-terminals.test-support'
import {
  hostPagesOnTheCallersComputer,
  openPage,
  ownersSide,
  servePagesHeadless
} from '../../../bots/team-share/teammate-browser-pages.test-support'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { chatTabCommandsSettled } from '../../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { structuredAgentSessionCreateParams } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { structuredAgentSessionCreateFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { typedByOf } from '../../../runtime/rpc/callers/rpc-caller-typed-by'
import { botMessageTypist } from '../../../bots/bot-typed-in-orca'
import { dispatchStarterOf } from '../../../bots/team-share/dispatch-starter'
import {
  itemsSeenOf,
  itemsViewerOf,
  markItemsSeen,
  ownerActor
} from '../../../runtime/rpc/methods/bots-items-owner-person'
import {
  BOT_SHARE_PROVISION_PHONE_METHOD,
  BOT_SHARE_REVOKE_PHONE_METHOD
} from '../../../../shared/bots/bot-share-phone'
import { BOT_ITEM_OWNER_VIEWER } from '../../../bots/bot-item-author'
import type { RpcContext } from '../../../runtime/rpc/core'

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

type Rig = Awaited<ReturnType<typeof rig>>
const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})
type Response = z.infer<typeof Response>

afterEach(async () => {
  setTeammateViewHost(null)
  setRuntimeBrowserCommandsFactory(null)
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
  registerRuntimeEnvironmentConnectivityHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view and paired tests here do not invoke store-backed list/remove handlers.
    store: {} as never,
    getUserDataPath: () => userDataPath,
    invalidateTransport: () => {}
  })
  registerRuntimeEnvironmentPassiveHandlers(() => userDataPath)
  const remoteRuntimeSubscriptions = new Map()
  registerRuntimeEnvironmentSubscriptionHandlers({
    getUserDataPath: () => userDataPath,
    remoteRuntimeSubscriptions,
    pendingSubscriptions: new Map(),
    recordLayoutFrame: () => {}
  })
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, methods: ALL_RPC_METHODS })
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
  return { K, selector, worktree: `id:${K}`, call, subscribe, remoteRuntimeSubscriptions }
}

const Frame = z.looseObject({
  worktree: z.string(),
  tabs: z.array(
    z.looseObject({
      id: z.string(),
      type: z.string(),
      parentTabId: z.string().optional(),
      customTitle: z.string().nullable().optional(),
      sessionId: z.string().optional(),
      browserPageId: z.string().optional()
    })
  ),
  tabGroups: z.array(z.looseObject({ id: z.string(), tabOrder: z.array(z.string()) })).optional()
})
const Created = z.object({ tab: z.looseObject({ id: z.string(), parentTabId: z.string() }) })

it('lands each act of the owner’s view in the teammate’s list and stream, his own Home byte for byte as it was', async () => {
  servePagesHeadless()
  const r = await rig()
  startTerminalsOnTheHost(r)
  hostPagesOnTheCallersComputer(r)
  await r.reveal('owner-desk', O)
  // His own device's chat, stamped as it always was.
  const owned = await r.create('owner-desk')
  await chatTabCommandsSettled()
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(owned)).toEqual({
    actsFor: [{ kind: 'owner' }]
  })
  await writeFile(join(r.profile.getFolderWorkspace(r.folderId)!.folderPath, 'notes.md'), '# hi\n')
  const owners = await ownersSide(r)
  const ownersSaved = JSON.stringify(r.runtime['store']!.getWorkspaceSession!())
  const mate = await r.subscribe('mate-desk')
  const view = openView(r)
  const mateSees = (act: string, check: (frame: z.infer<typeof Frame>) => boolean) =>
    vi.waitFor(() => expect(check(Frame.parse(mate.at(-1))), act).toBe(true))
  const ok = async (method: string, params: unknown) => {
    const answer = await view.call(method, params)
    expect(answer, `${method} ${JSON.stringify(answer)}`).toMatchObject({ ok: true })
    return answer.result
  }
  const listed = async () => Frame.parse(await ok('session.tabs.list', { worktree: view.worktree }))

  // The view reads their list by the window's key for it; their devices by the Home.
  expect((await listed()).worktree).toBe(view.K)
  const first = Created.parse(await ok('session.tabs.createTerminal', { worktree: view.worktree }))
  const second = Created.parse(await ok('session.tabs.createTerminal', { worktree: view.worktree }))
  await mateSees('new terminal', (f) => f.tabs.some((tab) => tab.id === first.tab.id))
  await ok('session.tabs.setTabProps', {
    worktree: view.worktree,
    tabId: first.tab.parentTabId,
    customTitle: 'Renamed by the owner'
  })
  await mateSees('rename', (f) =>
    f.tabs.some((tab) => tab.id === first.tab.id && tab.customTitle === 'Renamed by the owner')
  )
  const page = z.object({ browserPageId: z.string() }).parse(
    await ok('browser.tabCreate', {
      worktree: view.worktree,
      url: 'about:blank',
      placement: { kind: 'client', browserHostClientId: 'owner-view-host' }
    })
  ).browserPageId
  await chatTabCommandsSettled()
  await mateSees('new browser tab', (f) => f.tabs.some((tab) => tab.browserPageId === page))
  // The one trace of the owner: the page shows to them as open on his computer.
  expect(r.runtime['clientHostedBrowserRows'].row(page)?.hostDeviceName).toBe(
    r.runtime.readMachineName()
  )

  const group = (await listed()).tabGroups!.find((entry) => entry.tabOrder.length === 3)!
  const reordered = group.tabOrder.toReversed()
  await ok('session.tabs.move', {
    worktree: view.worktree,
    kind: 'reorder',
    tabId: reordered[0],
    targetGroupId: group.id,
    tabOrder: reordered
  })
  await mateSees(
    'reorder',
    (f) =>
      JSON.stringify(f.tabGroups?.find((entry) => entry.id === group.id)?.tabOrder) ===
      JSON.stringify(reordered)
  )
  await ok('session.tabs.move', {
    worktree: view.worktree,
    kind: 'split',
    tabId: second.tab.parentTabId,
    targetGroupId: group.id,
    splitDirection: 'right'
  })
  await mateSees('split', (f) => (f.tabGroups?.length ?? 0) === 2)
  await ok('session.tabs.openFile', { worktree: view.worktree, relativePath: 'notes.md' })
  await mateSees('open file', (f) =>
    f.tabs.some((tab) => tab.type === 'file' || tab.type === 'markdown')
  )

  const sessionId = randomUUID()
  const createdChat = await ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: view.worktree,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  expect(createdChat).toMatchObject({ ok: true })
  await chatTabCommandsSettled()
  await mateSees('new chat', (f) => f.tabs.some((tab) => tab.sessionId === sessionId))
  // The owner's chat, in their list.
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toEqual({
    actsFor: [{ kind: 'owner' }],
    listHolder: 'teammate:bot-1:usr_mate'
  })
  expect(r.runtime.chatTabPerson(sessionId)).toBe('teammate:bot-1:usr_mate')

  await ok('session.tabs.close', {
    worktree: view.worktree,
    tabId: second.tab.parentTabId,
    reason: 'user'
  })
  await mateSees('close', (f) => !f.tabs.some((tab) => tab.id === second.tab.id))
  await chatTabCommandsSettled()

  expect(await ownersSide(r)).toBe(owners)
  expect(JSON.stringify(r.runtime['store']!.getWorkspaceSession!())).toBe(ownersSaved)
  expect(r.runtime['store']!.getWorkspaceSession!().unifiedTabs?.[view.K]).toBeUndefined()
  // Their devices read the list the view wrote, as the Home; the view's picks are never saved.
  expect((await r.list('mate-desk')).worktree).toBe(r.workspace)
  expect(JSON.stringify(r.runtime['clientSessionTabSelections'].serialize())).not.toContain(
    'owner-view:'
  )
})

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
  // Any other host goes the paired path, as before.
  await expect(
    handlers.get('runtimeEnvironments:call')!(window().event, {
      selector: 'env-unknown',
      method: 'status.get'
    })
  ).rejects.toThrow('Unknown environment')

  const open = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
  await vi.waitFor(() => expect(open.frames[0]).toMatchObject({ ok: true }))
  const declined = SHARED.shares.map((share) =>
    share.accountId === TEAMMATE.accountId ? { ...share, declinedAt: 2 } : share
  )
  await r.runtime.bots.update(TEAMMATE.botId, () => ({ shares: declined }))

  expect(open.closed()).toBe(true)
  expect(await view.call('session.tabs.list', { worktree: view.worktree })).toMatchObject(refused)
  const late = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
  expect(late.frames).toMatchObject([refused])
  expect(late.closed()).toBe(true)
  // Another teammate's view stands on their own share.
  expect(await viewOf(OTHER)).toMatchObject({ ok: true })
})

it('changes nothing their devices read by viewing alone, and opens no Home for them', async () => {
  servePagesHeadless()
  const r = await rig({ firstOpen: true })
  startTerminalsOnTheHost(r)
  hostPagesOnTheCallersComputer(r)
  // A windowless host's census, as orca serve answers it from main's own graph.
  r.runtime['restoreHeadlessGraphAuthority']()
  const view = openView(r)
  const reads = async () => {
    await view.call('session.tabs.list', { worktree: view.worktree })
    await view.call('session.tabs.listAll', null)
    const open = await view.subscribe('session.tabs.subscribe', { worktree: view.worktree })
    await vi.waitFor(() => expect(open.frames[0]).toMatchObject({ ok: true }))
    open.handle.unsubscribe()
    await chatTabCommandsSettled()
  }

  await reads()
  // No Home Chat was opened for them: their own first call still opens it.
  expect(r.homeOf()).toBeNull()
  expect(r.runtime.teammateListHeldTabs(view.K)).toBe(false)
  const stream = await r.subscribe('mate-desk')
  expect(r.homeOf()).not.toBeNull()
  // A page of theirs open, and a terminal, then the owner looks again.
  await openPage(r, 'mate-desk')
  await r.call('mate-desk', 'session.tabs.createTerminal', { worktree: `id:${r.workspace}` })
  await chatTabCommandsSettled()
  const before = JSON.stringify(await r.list('mate-desk'))
  const frames = stream.length
  await reads()

  expect(JSON.stringify(await r.list('mate-desk'))).toBe(before)
  expect(stream.length).toBe(frames)
})

it('carries a terminal’s bytes both ways over the view’s binary lane', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const writes: [string, string][] = []
  const controller = r.runtime['ptyController']!
  r.runtime.setPtyController({
    ...controller,
    write: (ptyId: string, data: string) => (writes.push([ptyId, data]), true)
  })
  const view = openView(r)
  const Terminal = z.object({
    tab: z.looseObject({ ptyId: z.string(), terminal: z.string() })
  })
  const created = await view.call('session.tabs.createTerminal', { worktree: view.worktree })
  const { ptyId, terminal } = Terminal.parse(created.result).tab
  const frames: { opcode: number; text: string }[] = []
  const multiplex = await view.subscribe('terminal.multiplex', {}, (bytes) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame) {
      frames.push({ opcode: frame.opcode, text: new TextDecoder().decode(frame.payload) })
    }
  })
  await vi.waitFor(() => expect(multiplex.frames[0]).toMatchObject({ result: { type: 'ready' } }))
  const frame = (opcode: number, payload: Uint8Array, streamId = 1) =>
    multiplex.handle.sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: 0, payload }))

  // On the control stream, as the window's multiplexer subscribes a pane.
  frame(
    TerminalStreamOpcode.Subscribe,
    encodeTerminalStreamJson({
      terminal,
      streamId: 1,
      client: { id: 'view-pane', type: 'desktop' }
    }),
    0
  )
  await vi.waitFor(() =>
    expect(multiplex.frames).toContainEqual(
      expect.objectContaining({ result: expect.objectContaining({ type: 'subscribed' }) })
    )
  )
  r.runtime.onPtyData(ptyId, 'out of the host', 1_700_000_000_000)
  frame(TerminalStreamOpcode.Input, encodeTerminalStreamText('typed in the view'))

  await vi.waitFor(() =>
    expect(frames.some((entry) => entry.text.includes('out of the host'))).toBe(true)
  )
  await vi.waitFor(() => expect(writes).toContainEqual([ptyId, 'typed in the view']))
  multiplex.handle.unsubscribe()
})

it('stamps what the owner types in a teammate’s workspace as his own', () => {
  const view = {
    caller: { kind: 'paired-device' as const, deviceId: 'owner-view:k' },
    callerScope: { kind: 'bot-share' as const, ...TEAMMATE, viewedBy: 'owner' as const },
    runtime: {}
  }
  const typedBy = typedByOf(view)

  expect(typedBy).toEqual({ by: 'host' })
  expect(botMessageTypist(SHARED, typedBy)).toBe('owner')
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

it('starts a new shared-agent chat over a view as the owner in the teammate’s list without reusing empty chats or opening a host tab', async () => {
  const r = await rig()
  stubUserData()
  await r.reveal('owner-desk', O)
  const ownerBefore = await r.hostChats()
  const mate = await r.subscribe('mate-desk')
  const mateEmpty = z
    .object({ sessionId: z.string() })
    .parse(await r.call('mate-desk', 'bots.session.start', { botId: TEAMMATE.botId }))
  const view = openView(r)

  const startedReply = await view.call('bots.session.start', { botId: TEAMMATE.botId })
  expect(startedReply).toMatchObject({ ok: true })
  const started = z.object({ sessionId: z.string() }).parse(startedReply.result)

  expect(started.sessionId).not.toBe(mateEmpty.sessionId)
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(started.sessionId)).toEqual({
    actsFor: [{ kind: 'owner' }],
    listHolder: 'teammate:bot-1:usr_mate'
  })
  expect(r.runtime.chatTabPerson(started.sessionId)).toBe('teammate:bot-1:usr_mate')
  expect(await r.hostChats()).toEqual(ownerBefore)
  expect(r.host.isSessionTabVisible(started.sessionId)).toBe(false)

  // Revealing the started chat over the view puts its tab in the teammate's list alone.
  const revealed = await view.call('agentSession.reveal', {
    sessionId: started.sessionId,
    navigation: 'caller'
  })
  expect(revealed, JSON.stringify(revealed)).toMatchObject({ ok: true, result: { ok: true } })
  await chatTabCommandsSettled()
  await vi.waitFor(() =>
    expect(Frame.parse(mate.at(-1)).tabs.some((tab) => tab.sessionId === started.sessionId)).toBe(
      true
    )
  )
  expect(await r.hostChats()).toEqual(ownerBefore)
})

it('propagates the owner as chat author when launching a chat over a view', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const ownerBefore = await r.hostChats()
  const mate = await r.subscribe('mate-desk')
  const view = openView(r)

  const launchedReply = await view.call('agent.launch', {
    agent: 'codex',
    surface: 'chat',
    target: { kind: 'existing', worktree: view.worktree }
  })
  expect(launchedReply, JSON.stringify(launchedReply)).toMatchObject({ ok: true })
  const launched = z
    .object({
      outcome: z.object({ kind: z.literal('structured'), sessionId: z.string() })
    })
    .parse(launchedReply.result)
  const sessionId = launched.outcome.sessionId
  await chatTabCommandsSettled()

  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toEqual({
    actsFor: [{ kind: 'owner' }],
    listHolder: 'teammate:bot-1:usr_mate'
  })
  expect(r.runtime.chatTabPerson(sessionId)).toBe('teammate:bot-1:usr_mate')
  await vi.waitFor(() =>
    expect(Frame.parse(mate.at(-1)).tabs.some((tab) => tab.sessionId === sessionId)).toBe(true)
  )
  expect(await r.hostChats()).toEqual(ownerBefore)
})

it('treats the owner’s view as the owner for dispatch starters, items actor/seen marks, and refuses phone provisioning', async () => {
  const r = await rig()
  const viewScope = { kind: 'bot-share' as const, ...TEAMMATE, viewedBy: 'owner' as const }
  const mateScope = { kind: 'bot-share' as const, ...TEAMMATE }

  // Dispatch starter: owner's view starts owner work; teammate's device starts teammate work.
  expect(dispatchStarterOf(r.runtime, r.runtime.bots.list(), { kind: 'system' }, viewScope)).toBe(
    'owner'
  )
  expect(dispatchStarterOf(r.runtime, r.runtime.bots.list(), { kind: 'system' }, mateScope)).toBe(
    `account:${TEAMMATE.accountId}`
  )

  // Items actor, viewer, and seen marks stay the owner's when viewing, and the teammate's on their own device.
  await r.runtime.bots.update(TEAMMATE.botId, () => ({
    itemsSeen: 7,
    itemsSeenBy: { [TEAMMATE.accountId]: 3 }
  }))
  const agentRow = () => r.runtime.bots.list().find((entry) => entry.id === TEAMMATE.botId)!
  const makeContext = (
    callerScope: typeof viewScope | typeof mateScope,
    pairedDeviceId: string
  ): RpcContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: items helpers read runtime, caller, pairedDeviceId and callerScope.
    ({
      runtime: r.runtime,
      caller: { kind: 'paired-device', deviceId: pairedDeviceId },
      pairedDeviceId,
      callerScope
    }) as RpcContext
  const viewCtx = makeContext(viewScope, 'owner-view:k')
  const mateCtx = makeContext(mateScope, 'mate-desk')

  expect(ownerActor(viewCtx)).toEqual({ kind: 'owner', device: 'owner-view:k' })
  expect(ownerActor(mateCtx)).toEqual({
    kind: 'owner',
    device: 'mate-desk',
    person: { accountId: TEAMMATE.accountId, name: 'Mate' }
  })
  expect(itemsViewerOf(viewCtx)).toBe(BOT_ITEM_OWNER_VIEWER)
  expect(itemsViewerOf(mateCtx)).toBe(TEAMMATE.accountId)
  expect(itemsSeenOf(viewCtx, agentRow())).toBe(7)
  expect(itemsSeenOf(mateCtx, agentRow())).toBe(3)

  await markItemsSeen(viewCtx, TEAMMATE.botId, 9)
  expect(agentRow().itemsSeen).toBe(9)
  expect(agentRow().itemsSeenBy?.[TEAMMATE.accountId]).toBe(3)
  await markItemsSeen(mateCtx, TEAMMATE.botId, 5)
  expect(agentRow().itemsSeen).toBe(9)
  expect(agentRow().itemsSeenBy?.[TEAMMATE.accountId]).toBe(5)

  // Phone provisioning and revocation are refused over a view even when share devices are installed.
  const provisioned: string[] = []
  const revoked: string[] = []
  vi.spyOn(r.runtime.botShareDevices!, 'provisionBotSharePhone').mockImplementation(
    async (parentDeviceId: string) => {
      provisioned.push(parentDeviceId)
      return { deviceId: 'phone-1', sealedOffer: 'sealed' }
    }
  )
  vi.spyOn(r.runtime.botShareDevices!, 'revokeBotSharePhone').mockImplementation(
    async (parentDeviceId: string, deviceId: string) => {
      revoked.push(`${parentDeviceId}:${deviceId}`)
      return true
    }
  )
  const phoneParams = {
    devicePublicKey: randomBytes(32).toString('base64'),
    sealKey: randomBytes(32).toString('base64'),
    credentialHash: randomBytes(32).toString('base64url')
  }
  const view = openView(r)
  expect(await view.call(BOT_SHARE_PROVISION_PHONE_METHOD, phoneParams)).toMatchObject({
    ok: false,
    error: { message: 'share_phone_refused' }
  })
  expect(await view.call(BOT_SHARE_REVOKE_PHONE_METHOD, { deviceId: 'phone-1' })).toMatchObject({
    ok: false,
    error: { message: 'share_phone_refused' }
  })
  expect(provisioned).toEqual([])
  expect(revoked).toEqual([])

  // The teammate's own computer still provisions and revokes its phone.
  await expect(r.call('mate-desk', BOT_SHARE_PROVISION_PHONE_METHOD, phoneParams)).resolves.toEqual(
    {
      deviceId: 'phone-1',
      sealedOffer: 'sealed'
    }
  )
  await expect(
    r.call('mate-desk', BOT_SHARE_REVOKE_PHONE_METHOD, { deviceId: 'phone-1' })
  ).resolves.toEqual({ revoked: true })
  expect(provisioned).toEqual(['mate-desk'])
  expect(revoked).toEqual(['mate-desk:phone-1'])
})

it('hosts a page the owner opens while viewing on this computer, over the view, shown to the teammate as open on his computer', async () => {
  servePagesHeadless()
  const r = await rig()
  const mate = await r.subscribe('mate-desk')
  const view = openView(r)
  // This computer's browser host attaches as a device's does, its one link the view itself.
  const environment = linkTeammateView(view.selector, r.runtime.readMachineName())
  const commands: string[] = []
  const lease = new PairedRuntimeBrowserHostLease({
    connection: getPreferredPairedRuntimeConnection(environment),
    authorityRuntimeId: r.runtime.getRuntimeId(),
    browserHostClientId: 'owner-view-host',
    hostCapabilities: ['webview', BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY],
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    pageReconciliationProtocolVersion: 1,
    leaseReconnectProtocolVersion: 1,
    getPageInventory: () => [],
    onPageCommand: (event) => {
      commands.push(event.command.type)
      return { status: 'completed' }
    }
  })
  try {
    await lease.start()
    const answer = Response.parse(
      await view.call('browser.tabCreate', {
        worktree: view.worktree,
        url: 'about:blank',
        placement: { kind: 'client', browserHostClientId: 'owner-view-host' }
      })
    )
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
    const page = z.object({ browserPageId: z.string() }).parse(answer.result).browserPageId
    expect(commands).toContain('createPage')
    await chatTabCommandsSettled()
    await vi.waitFor(() =>
      expect(Frame.parse(mate.at(-1)).tabs.some((tab) => tab.browserPageId === page)).toBe(true)
    )
    expect(r.runtime['clientHostedBrowserRows'].row(page)?.hostDeviceName).toBe(
      r.runtime.readMachineName()
    )
  } finally {
    await lease.close()
  }
})

it('reads a diff in their workspace over the view, as their devices read the Home’s', async () => {
  const r = await rig()
  const home = r.profile.getFolderWorkspace(r.folderId)!.folderPath
  const git = (...args: string[]) => execFileSync('git', ['-C', home, ...args], { stdio: 'ignore' })
  await writeFile(join(home, 'notes.md'), 'before\n')
  git('init', '-q')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init')
  await writeFile(join(home, 'notes.md'), 'after\n')
  const view = openView(r)
  const answer = Response.parse(
    await view.call('git.diff', { worktree: view.worktree, filePath: 'notes.md', staged: false })
  )
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
  expect(JSON.stringify(answer.result)).toContain('after')
  // A device of theirs names the Home and reads the same.
  const params = { worktree: `id:${r.workspace}`, filePath: 'notes.md', staged: false }
  expect(JSON.stringify(await r.call('mate-desk', 'git.diff', params))).toContain('after')
})

it('answers this computer’s own facts on a view as the window’s own runtime does, and nothing else of the owner’s', async () => {
  const r = await rig()
  const view = openView(r)
  // A teammate's device is refused these; the window reads them whatever workspace it shows.
  for (const method of ['settings.get', 'ui.get', 'host.pwsh.isAvailable']) {
    const answer = await view.call(method)
    expect(answer, `${method} ${JSON.stringify(answer)}`).toMatchObject({ ok: true })
  }
  // Anything else stays as their device's: the owner's browser profiles stay out of reach over the view.
  expect(await view.call('browser.profileList')).toMatchObject({
    ok: false,
    error: { code: 'forbidden' }
  })
  // A stream their device has no use of stays open and quiet, so nothing retries it.
  const completions = await view.subscribe('agentSession.subscribeTurnCompletions', {})
  // A later call's answer orders after anything the stream would have said first.
  await view.call('status.get')
  expect(completions.frames).toEqual([])
  expect(completions.closed()).toBe(false)
  completions.handle.unsubscribe()
})
