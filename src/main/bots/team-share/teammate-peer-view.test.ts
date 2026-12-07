// A teammate's connection that names another teammate's workspace acts there as the owner's window view
// does: through the host's real socket handler, dispatcher, runtime, chat host and store. Its acts land
// in that teammate's list as the viewer's own; the owner's tab list, picks and window stay as they were.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import { structuredAgentSessionCreateParams } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  hostPagesOnTheCallersComputer,
  ownersSide,
  servePagesHeadless
} from './teammate-browser-pages.test-support'
import { mkdir, writeFile } from 'node:fs/promises'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { startTerminalsOnTheHost } from './teammate-terminals.test-support'
import {
  O,
  OTHER,
  rig,
  settleTeammateRig,
  stubUserData,
  TEAMMATE
} from './teammate-tabs.test-support'
import { peerViewEnded } from './teammate-peer-view-request'
import { peerViewDeviceOfSocket } from './teammate-view-caller'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

type Rig = Awaited<ReturnType<typeof rig>>
const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})
const Frame = z.looseObject({
  worktree: z.string(),
  tabs: z.array(z.looseObject({ id: z.string(), sessionId: z.string().optional() }))
})
const Created = z.object({ tab: z.looseObject({ id: z.string(), parentTabId: z.string() }) })

/** Other's computer, signed in on the host's socket handler with `teammateView` naming `viewed`. */
async function otherViews(
  r: Rig,
  viewed: string = TEAMMATE.accountId,
  { workspaceTier = true }: { workspaceTier?: boolean } = {}
) {
  // The rig's devices stand for Mate's and the owner's; the server only signs in Other's.
  const devices = r.runtime.botShareDevices
  const server = new OrcaRuntimeRpcServer({
    runtime: r.runtime,
    // Under the rig's root so its per-test cleanup removes it.
    userDataPath: mkdtempSync(join(root, 'teammate-peer-view-'))
  })
  server['loadPairingIdentity']()
  r.runtime.botShareDevices = devices
  const row = await server.getBotShareDevices()!.add({
    ...OTHER,
    scope: 'runtime',
    devicePublicKeyB64: Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
  const socket = {
    connectionId: `socket-${row.deviceId}`,
    device: {
      deviceId: row.deviceId,
      scope: 'runtime',
      clientId: row.deviceId,
      callerFingerprint: 'other',
      credentialRevision: 0,
      botShare: OTHER,
      teammateView: { accountId: viewed }
    },
    transcriptHashB64: null,
    clientCapabilities: remoteRuntimeClientCapabilities([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      ...(workspaceTier ? [BOTS_SHARE_WORKSPACES_CAPABILITY] : [])
    ]),
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket
  const call = async (method: string, params?: unknown) => {
    const replies: unknown[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({ id: `${method}-${randomUUID()}`, method, params }),
      (reply: string) => void replies.push(JSON.parse(reply)),
      () => true,
      undefined,
      undefined,
      null,
      socket
    )
    return Response.parse(replies.at(-1))
  }
  const ok = async (method: string, params?: unknown) => {
    const answer = await call(method, params)
    expect(answer, `${method} ${JSON.stringify(answer)}`).toMatchObject({ ok: true })
    return answer.result
  }
  // The agent's Home: the rig's workspace, or another when the rig's is a worker's.
  const K = personWorkspaceKey({
    folderWorkspaceId: r.runtime.bots.list()[0]!.folderWorkspaceId,
    botId: TEAMMATE.botId,
    accountId: viewed
  })
  return { call, ok, K, worktree: `id:${K}`, device: socket.device, server, socket }
}

it('lands a teammate’s acts in the workspace they view, as theirs, the owner’s side byte for byte as it was', async () => {
  servePagesHeadless()
  const r = await rig()
  startTerminalsOnTheHost(r)
  await r.reveal('owner-desk', O)
  await chatTabCommandsSettled()
  const owners = await ownersSide(r)
  const ownersSaved = JSON.stringify(r.runtime['store']!.getWorkspaceSession!())
  // Mate's own computer, which has picked nothing in their list: it shows what that list selects,
  // here a tab the owner opened there.
  await r.call('owner-desk', 'session.tabs.createTerminal', {
    worktree: `id:${r.workspace}`,
    person: { accountId: TEAMMATE.accountId }
  })
  await chatTabCommandsSettled()
  const matesShown = (await r.list('mate-desk')).activeTabId
  expect(matesShown).not.toBeNull()
  const mate = await r.subscribe('mate-desk')
  const mateSees = (act: string, check: (frame: z.infer<typeof Frame>) => boolean) =>
    vi.waitFor(() => expect(check(Frame.parse(mate.at(-1))), act).toBe(true))
  const view = await otherViews(r)

  // Mate's list, keyed as the viewer's window keys it.
  const listed = Frame.parse(await view.ok('session.tabs.list', { worktree: view.worktree }))
  expect(listed.worktree).toBe(view.K)
  const terminal = Created.parse(
    await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
  )
  await mateSees('new terminal', (f) => f.tabs.some((tab) => tab.id === terminal.tab.id))
  // Mate's computer still shows what it showed.
  expect((await r.list('mate-desk')).activeTabId).toBe(matesShown)

  const sessionId = randomUUID()
  await view.ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: view.worktree,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  await chatTabCommandsSettled()
  // Other's chat, in Mate's list.
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toMatchObject({
    actsFor: [{ kind: 'person', userId: OTHER.accountId }],
    listHolder: 'teammate:bot-1:usr_mate'
  })
  expect(r.runtime.chatTabPerson(sessionId)).toBe('teammate:bot-1:usr_mate')
  await mateSees('new chat', (f) => f.tabs.some((tab) => tab.sessionId === sessionId))
  expect((await r.list('mate-desk')).activeTabId).toBe(matesShown)
  expect((await r.list('other-desk')).tabs.some((tab) => tab.sessionId === sessionId)).toBe(false)

  // A file and a page they open there: in Mate's list, Mate's screen as it was.
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes/plan.md'), '# Plan\n')
  await view.ok('session.tabs.openFile', { worktree: view.worktree, relativePath: 'notes/plan.md' })
  await mateSees('file', (f) => f.tabs.length > 2)
  expect((await r.list('mate-desk')).activeTabId).toBe(matesShown)
  hostPagesOnTheCallersComputer(r)
  await view.ok('browser.tabCreate', {
    worktree: view.worktree,
    url: 'about:blank',
    activate: true,
    placement: { kind: 'client', browserHostClientId: 'other-desk-host' }
  })
  await chatTabCommandsSettled()
  expect((await r.list('mate-desk')).activeTabId).toBe(matesShown)

  await view.ok('session.tabs.close', {
    worktree: view.worktree,
    tabId: terminal.tab.parentTabId,
    reason: 'user'
  })
  await mateSees('close', (f) => !f.tabs.some((tab) => tab.id === terminal.tab.id))
  await chatTabCommandsSettled()

  expect(await ownersSide(r)).toBe(owners)
  expect(JSON.stringify(r.runtime['store']!.getWorkspaceSession!())).toBe(ownersSaved)
  // Nothing Other opened moved what Mate's computer shows.
  expect((await r.list('mate-desk')).activeTabId).toBe(matesShown)
  // The view's picks die with it, as the owner's view's do.
  expect(JSON.stringify(r.runtime['clientSessionTabSelections'].serialize())).not.toContain(
    'peer-view:'
  )
})

it('refuses a view without workspace access, of oneself, or of a share not accepted, and ends one with its share', async () => {
  const r = await rig()
  const refused = { ok: false, error: { message: 'unknown_tab_list_person' } }
  const list = (view: Awaited<ReturnType<typeof otherViews>>) =>
    view.call('session.tabs.list', { worktree: view.worktree })

  expect(
    await list(await otherViews(r, TEAMMATE.accountId, { workspaceTier: false }))
  ).toMatchObject(refused)
  expect(await list(await otherViews(r, OTHER.accountId))).toMatchObject(refused)
  expect(await list(await otherViews(r, 'usr_stranger'))).toMatchObject(refused)

  const view = await otherViews(r)
  expect(await list(view)).toMatchObject({ ok: true })
  expect(peerViewEnded(view.device, r.runtime.bots.list())).toBe(false)

  // Mate's share is removed: the view's socket is closed, and any next call is refused.
  const closeSockets = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the server calls only closeSockets on its wiring here.
  view.server['mobileSocketWiring'] = { closeSockets } as never
  await r.runtime.bots.update(TEAMMATE.botId, (bot) => ({
    shares: bot.shares!.filter(
      (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
    )
  }))
  const [ended] = closeSockets.mock.calls.at(-1)!
  expect(ended({ device: view.device })).toBe(true)
  expect(ended({ device: { ...view.device, teammateView: undefined } })).toBe(false)
  expect(await list(view)).toMatchObject(refused)
})

it('keeps a chat a teammate started in another’s list there after the starter is removed', async () => {
  const r = await rig()
  stubUserData()
  const view = await otherViews(r)
  const sessionId = randomUUID()
  await view.ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: view.worktree,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  await chatTabCommandsSettled()
  await r.runtime.bots.update(TEAMMATE.botId, (bot) => ({
    shares: bot.shares!.filter(
      (share) => share.kind !== 'account' || share.accountId !== OTHER.accountId
    )
  }))
  expect(r.runtime.chatTabPerson(sessionId)).toBe('teammate:bot-1:usr_mate')
})

it('opens a new chat per person and list: a viewer’s id never lands in the viewed person’s, nor an empty one of another list', async () => {
  const r = await rig()
  stubUserData()
  const view = await otherViews(r)
  const Started = z.object({ sessionId: z.string() })
  const start = async (call: (method: string, params: unknown) => Promise<unknown>) =>
    Started.parse(await call('bots.session.start', { botId: TEAMMATE.botId, newChatId: 'n1' }))
      .sessionId
  const inMates = await start(view.ok)
  const mates = await start((method, params) => r.call('mate-desk', method, params))
  expect(mates).not.toBe(inMates)
  // Other's New chat in their own workspace: never the empty one they left in Mate's list.
  const own = Started.parse(
    await r.call('other-desk', 'bots.session.start', { botId: TEAMMATE.botId })
  ).sessionId
  expect(own).not.toBe(inMates)
})

it('opens a new chat in the owner’s workspace apart from the same id in the teammate’s own', async () => {
  const r = await rig()
  stubUserData()
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  const Started = z.object({ sessionId: z.string() })
  const start = async (call: (method: string, params: unknown) => Promise<unknown>) =>
    Started.parse(await call('bots.session.start', { botId: TEAMMATE.botId, newChatId: 'n1' }))
      .sessionId
  const inOwners = await start(view.ok)
  const own = await start((method, params) => r.call('other-desk', method, params))
  expect(own).not.toBe(inOwners)
  // Each id opens its own list's chat again.
  expect(await start(view.ok)).toBe(inOwners)
})

it('refuses every call of a signed-in teammate while sharing is off, and serves it again once back', async () => {
  const r = await rig()
  const view = await otherViews(r)
  await view.ok('bots.list', {})
  delete process.env.ORCA_TEST_TEAM_SHARING
  expect(await view.call('bots.list', {})).toMatchObject({
    ok: false,
    error: { code: 'unauthorized' }
  })
  // Its device row was kept, so turning sharing back on needs no new pairing.
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  await view.ok('bots.list', {})
})

it('forgets a view’s picks when its socket closes', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const view = await otherViews(r)
  const terminal = Created.parse(
    await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
  )
  await view.ok('session.tabs.activate', {
    worktree: view.worktree,
    tabId: terminal.tab.parentTabId,
    navigation: 'caller'
  })
  const clients = () => [...r.runtime['clientSessionTabSelections']['statesByClient'].keys()]
  expect(clients().some((client) => client.startsWith('peer-view:'))).toBe(true)
  const wiring = view.server['ensureMobileSocketWiring'](
    view.server['deviceRegistry']!,
    view.server['e2eeKeypair']!
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onClose reads only the socket's ids, device and ws, which the stand-in has.
  wiring['onClose']({ ...view.socket, ws: {} } as never, false)
  expect(clients().some((client) => client.startsWith('peer-view:'))).toBe(false)
})

it('names the viewer as who types in the viewed list, and ends the view once the viewer is removed', async () => {
  const r = await rig()
  const view = await otherViews(r)
  const device = peerViewDeviceOfSocket(view.device, r.runtime.bots.list())!
  expect(view.server.pairedDeviceTypist(device)).toEqual({ id: OTHER.accountId, name: 'Other' })
  expect(view.server.pairedDeviceName(device)).toBe('Other')
  expect(peerViewEnded(view.device, r.runtime.bots.list())).toBe(false)
  await r.runtime.bots.update(TEAMMATE.botId, (bot) => ({
    shares: bot.shares!.filter(
      (share) => share.kind !== 'account' || share.accountId !== OTHER.accountId
    )
  }))
  expect(peerViewEnded(view.device, r.runtime.bots.list())).toBe(true)
})

it('refuses a teammate’s forced invite or remove, on their own connection or a view, the list as it was', async () => {
  const r = await rig()
  const sharesBefore = JSON.stringify(r.runtime.bots.list()[0]!.shares)
  const view = await otherViews(r)
  const remove = { botId: TEAMMATE.botId, shareId: `share-${OTHER.accountId}` }
  const add = { botId: TEAMMATE.botId, emails: ['new@example.com'] }

  for (const [method, params] of [
    ['bots.teamShares.remove', remove],
    ['bots.teamShares.add', add],
    ['bots.teamShares.resend', remove]
  ] as const) {
    expect(await r.send('mate-desk', method, params), method).toMatchObject({ ok: false })
    expect(await view.call(method, params), method).toMatchObject({ ok: false })
  }
  expect(JSON.stringify(r.runtime.bots.list()[0]!.shares)).toBe(sharesBefore)
})

it('lands a teammate’s acts in the owner’s own workspace in his list, as theirs, his window and picks as they were', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await r.reveal('owner-desk', O)
  await chatTabCommandsSettled()
  const hostActive = async () => (await r.runtime.listMobileSessionTabs(r.workspace)).activeTabId
  const ownerPicks = () =>
    JSON.stringify(
      Object.entries(r.runtime['clientSessionTabSelections'].serialize()).filter(([device]) =>
        device.startsWith('owner-')
      )
    )
  const active = await hostActive()
  const picks = ownerPicks()
  const mates = JSON.stringify((await r.list('mate-desk')).tabs)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  try {
    const listed = Frame.parse(await view.ok('session.tabs.list', { worktree: view.worktree }))
    expect(listed.worktree).toBe(view.K)
    expect(listed.tabs.some((tab) => tab.sessionId === O)).toBe(true)
    const terminal = Created.parse(
      await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
    )
    const sessionId = randomUUID()
    await view.ok(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId,
        worktree: view.worktree,
        agent: 'codex',
        randomUuid: randomUUID
      })
    )
    await chatTabCommandsSettled()
    // His list holds them, for him to see; the chat is Other's.
    const owners = (await r.list('owner-desk')).tabs
    expect(owners.some((tab) => tab.id === terminal.tab.id)).toBe(true)
    expect(owners.some((tab) => tab.sessionId === sessionId)).toBe(true)
    expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toMatchObject({
      actsFor: [{ kind: 'person', userId: OTHER.accountId }],
      listHolder: 'owner'
    })
    expect(r.runtime.chatTabPerson(sessionId)).toBe('owner')

    // Nothing moved, focused or reselected his window, and Mate's list is as it was.
    expect(await hostActive()).toBe(active)
    expect(ownerPicks()).toBe(picks)
    // His window gets the new tabs (revealTerminalSession adds one, unfocused) and nothing that moves it.
    const moves = new Set([
      'activateWorktree',
      'focusTerminal',
      'focusEditorTab',
      'openFile',
      'openDiff'
    ])
    expect(probe.relays.filter((relay) => moves.has(relay.name))).toEqual([])
    expect(JSON.stringify((await r.list('mate-desk')).tabs)).toBe(mates)
  } finally {
    probe.close()
  }
})

it('acts in the owner’s Home on his view as his window does: his Home Chat, his read marks kept, picks and closes as anyone’s', async () => {
  const r = await rig()
  stubUserData()
  startTerminalsOnTheHost(r)
  r.profile.updateFolderWorkspace(r.folderId, {
    externalConversations: [
      {
        source: 'slack',
        externalId: 'C1:1',
        sessionId: O,
        agent: 'codex',
        paneKey: O,
        createdAt: 1,
        seenAt: null
      }
    ]
  })
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  // His Home Chat, not Other's.
  const opened = z
    .object({ sessionId: z.string() })
    .parse(await view.ok('bots.chat.open', { botId: TEAMMATE.botId }))
  expect(opened.sessionId).toBe(r.runtime.bots.list()[0]!.chatSessionId)
  const own = z
    .object({ sessionId: z.string() })
    .parse(await r.call('other-desk', 'bots.chat.open', { botId: TEAMMATE.botId }))
  expect(own.sessionId).not.toBe(opened.sessionId)

  // Picking and closing in his list, typed as Other.
  const terminal = Created.parse(
    await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
  )
  await view.ok('session.tabs.activate', {
    worktree: view.worktree,
    tabId: terminal.tab.parentTabId,
    navigation: 'caller'
  })
  await view.ok('session.tabs.close', {
    worktree: view.worktree,
    tabId: terminal.tab.parentTabId,
    reason: 'user'
  })
  await chatTabCommandsSettled()
  expect((await r.list('owner-desk')).tabs.some((tab) => tab.id === terminal.tab.id)).toBe(false)
  const device = peerViewDeviceOfSocket(view.device, r.runtime.bots.list())!
  expect(view.server.pairedDeviceTypist(device)).toEqual({ id: OTHER.accountId, name: 'Other' })
  // Reading his chat on his view leaves his read marks his.
  await view.ok('agentSession.acknowledgeAttention', {
    sessionId: O,
    observedCursor: { epoch: 'epoch-1', sequence: 1 }
  })
  expect(r.profile.getFolderWorkspace(r.folderId)?.externalConversations?.[0]?.seenAt).toBeNull()
})

it('keeps a chat a teammate started in the owner’s list his after they are removed', async () => {
  const r = await rig()
  stubUserData()
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  const sessionId = randomUUID()
  await view.ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: view.worktree,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  await chatTabCommandsSettled()
  await r.runtime.bots.update(TEAMMATE.botId, (bot) => ({
    shares: bot.shares!.filter(
      (share) => share.kind !== 'account' || share.accountId !== OTHER.accountId
    )
  }))
  expect(r.runtime.chatTabPerson(sessionId)).toBe('owner')
})

it('records a chat a teammate starts in a worker workspace from their view of the owner’s as theirs', async () => {
  const r = await rig({ home: 'other' })
  stubUserData()
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  const sessionId = randomUUID()
  await view.ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: `id:${r.workspace}`,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  await chatTabCommandsSettled()
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toMatchObject({
    actsFor: [{ kind: 'person', userId: OTHER.accountId }]
  })
})

it('reads the owner’s agent, chats and Home on his view, as a view of a teammate reads theirs', async () => {
  const r = await rig()
  stubUserData()
  // His Home Chat is his chat O.
  r.profile.saveBot({ ...r.runtime.bots.list()[0]!, chatSessionId: O })
  const view = await otherViews(r, OWNER_VIEW_ACCOUNT)
  const owners = O
  const Listed = z.looseObject({
    bots: z.array(z.looseObject({ id: z.string(), chatSessionId: z.string().nullable() }))
  })
  expect(Listed.parse(await view.ok('bots.list')).bots[0]?.chatSessionId).toBe(owners)
  const Tree = z.object({
    chats: z.array(z.looseObject({ chatId: z.string(), origin: z.string().optional() }))
  })
  const tree = Tree.parse(await view.ok('bots.chatTree', { botId: TEAMMATE.botId }))
  const homes = tree.chats.filter((chat) => chat.origin === 'home').map((chat) => chat.chatId)
  expect(homes).toEqual([owners])
  // His tabs and read marks stay his.
  expect(JSON.stringify(tree)).not.toMatch(/"unseen"|"tab"/)
})
