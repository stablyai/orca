// The host's own window views a teammate's workspace as one more device of theirs, over the window's
// environment channel: the real IPC handlers and preload protocol, dispatcher, runtime, chat host and
// store. Its acts land in their list as the owner's; viewing alone changes nothing anyone reads.
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerRuntimeEnvironmentPassiveHandlers } from '../connectivity/runtime-environment-connectivity-handlers'
import { registerRuntimeEnvironmentSubscriptionHandlers } from '../subscriptions/runtime-environment-subscription-handlers'
import { setTeammateViewHost } from './teammate-view-channel'
import { subscribeRuntimeEnvironmentFromPreload } from '../../../../preload/runtime/runtime-environment-subscriptions'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { ALL_RPC_METHODS } from '../../../runtime/rpc/methods/rpc-method-registry'
import {
  O,
  OTHER,
  rig,
  settleTeammateRig,
  SHARED,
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
import { structuredAgentSessionCreateFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { typedByOf } from '../../../runtime/rpc/callers/rpc-caller-typed-by'
import { botMessageTypist } from '../../../bots/bot-typed-in-orca'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
const windows = vi.hoisted(() => new WeakSet<object>())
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
  BrowserWindow: { fromWebContents: (contents: object) => (windows.has(contents) ? {} : null) }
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
function window(options: { isWindow?: boolean; subframe?: boolean } = {}) {
  const heard = new EventEmitter()
  const contents = Object.assign(new EventEmitter(), {
    id: Math.floor(Math.random() * 1e6),
    mainFrame: { frameToken: randomUUID() },
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string, payload: unknown) => heard.emit(channel, {}, payload)
  })
  if (options.isWindow !== false) {
    windows.add(contents)
  }
  const event = {
    sender: contents,
    senderFrame: options.subframe ? { frameToken: randomUUID() } : contents.mainFrame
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
  registerRuntimeEnvironmentPassiveHandlers(() => mkdtempSync(join(tmpdir(), 'teammate-view-')))
  registerRuntimeEnvironmentSubscriptionHandlers({
    getUserDataPath: () => tmpdir(),
    remoteRuntimeSubscriptions: new Map(),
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
  return { K, selector, worktree: `id:${K}`, call, subscribe }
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
  await ok('agentSession.create', {
    envelope: {
      sessionId,
      clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
      expectedRuntimeFence: null,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId,
        worktree: `id:${r.workspace}`,
        agent: 'codex'
      })
    },
    worktree: view.worktree,
    agent: 'codex'
  })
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
  for (const from of [window({ isWindow: false }), window({ subframe: true })]) {
    expect(await view.call('status.get', undefined, from)).toMatchObject(refused)
  }
  // A window's own status read and Connect of the view answer as its device's status.get.
  expect(
    await handlers.get('runtimeEnvironments:getStatus')!(window().event, {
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
  r.runtime.onPtyData(ptyId, 'out of the host', Date.now())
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
