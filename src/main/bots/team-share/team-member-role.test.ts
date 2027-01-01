// A team Member uses a shared agent and cannot change it or reach the owner's computer, through the
// host's real sockets, dispatcher, runtime and stores. What this catches is somebody getting access
// their team took away.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  isBotTeamPausedRefusal,
  readBotMemberRefusal,
  type BotTeam,
  type TeamRole
} from '#shared/bots/sharing/bot-share-role'
import { botInvitedShares } from '#shared/bots/sharing/bot-view-only-shares'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { OWNER_VIEW_ACCOUNT } from '#shared/workspace/identity/person-workspace-key'
import type * as SecureFileWrite from '#shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { LarkRestClient } from '../../lark/lark-rest-client'
import { DECLARED_RPC_CALLERS } from '../../runtime/rpc/callers/declared-rpc-callers.generated'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { botAutomationServiceOptions } from '../../automations/bot-automation-service-wiring'
import { runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { BotShareRoles } from './bot-share-roles'
import { botShareScopedView } from './bot-share-scoped-view'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import {
  B,
  C,
  O,
  OTHER,
  rig as rigByHand,
  settleTeammateRig,
  TEAMMATE
} from './teammate-tabs.test-support'

const disk = vi.hoisted(() => ({ syncFails: false }))
vi.mock('#shared/secure-storage/secure-file-async-write', async (original) => {
  const real = await original<typeof SecureFileWrite>()
  return {
    ...real,
    // The file is in place, then its folder can't be synced.
    writeSecureFileAsync: async (...write: Parameters<typeof real.writeSecureFileAsync>) => {
      const written = await real.writeSecureFileAsync(...write)
      if (disk.syncFails) {
        throw new Error('EIO: fsync')
      }
      return written
    }
  }
})

withTeamSharingOn()
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await settleTeammateRig()
})

const HOUR = 60 * 60 * 1000
// ast-grep-ignore: test-no-wall-clock -- the host under test reads the real clock, and a list read now counts for an hour either way.
const NOW = Date.now()

/** The bot's team, with Mate on it in this role; null: Mate isn't on it. */
const team = (role: TeamRole | null, readAt = NOW): BotTeam => ({
  key: 'key-1',
  orgId: 'org-1',
  teamName: 'Acme',
  ownerId: 'usr_owner',
  readAt,
  people: role ? [{ accountId: TEAMMATE.accountId, email: 'mate@example.com', role }] : []
})
const saveTeam = (r: Rig, saved: BotTeam | null) =>
  rolesOf(r).saveTeams(new Map([[TEAMMATE.botId, saved]]))

/** Mate has the bot through the team, Other by hand. */
async function rig() {
  const r = await rigByHand()
  await r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    shares: shares.map((share) =>
      share.shareId === `share-${TEAMMATE.accountId}`
        ? { ...share, shareId: 'team-key-1-mate' }
        : share
    )
  }))
  return r
}

type Rig = Awaited<ReturnType<typeof rigByHand>>

const PageAnswer = z.object({ result: z.object({ page: z.looseObject({}) }) })

const loseShare = (r: Rig) =>
  r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    shares: shares.filter((one) => one.kind !== 'account' || one.accountId !== TEAMMATE.accountId)
  }))

// How somebody who has the bot by hand stops being the one who connects its chat apps.
const connectsNoMore = [
  ['somebody who loses the bot', loseShare],
  ['somebody other than the owner once the bot is on a team', (r: Rig) => saveTeam(r, team(null))]
] as const

/** Mate's own computer, connected to the host over a real socket with its share key. */
async function matesComputer(r: Rig, { worksInWorkspaces = true } = {}) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'team-member-role-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: r.runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const key = nacl.sign.keyPair()
  const bot = r.runtime.parts.bots.records.list().find((entry) => entry.id === TEAMMATE.botId)!
  const { deviceId } = await server.getBotShareDevices()!.add({
    ...TEAMMATE,
    // On one list alone: a team's share left beside a View only one is never read.
    acceptedShareId: botInvitedShares(bot).find(
      (share) => share.kind === 'account' && share.accountId === TEAMMATE.accountId
    )?.shareId,
    scope: 'runtime',
    devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
  })
  const connection: PairedRuntimeConnection = {
    endpoint: server.getWebSocketEndpoint()!,
    hostPublicKeyB64: Buffer.from(server.getE2EEKeypair()!.publicKey).toString('base64'),
    pairedDeviceId: deviceId,
    credential: {
      kind: 'device-key',
      deviceId,
      sign: async (message) => nacl.sign.detached(message, key.secretKey)
    }
  }
  const clientCapabilities = remoteRuntimeClientCapabilities([
    ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
    ...(worksInWorkspaces ? [BOTS_SHARE_WORKSPACES_CAPABILITY] : [])
  ])
  const call = (method: string, params: unknown = {}, teammateView?: { accountId: string }) =>
    sendRemoteRuntimeRequestOnSocket(
      { ...connection, credential: { ...connection.credential, teammateView } },
      method,
      params,
      10_000,
      undefined,
      undefined,
      undefined,
      clientCapabilities
    )
  const open = async (method: string, params: unknown) => {
    const seen: { answers: unknown[]; closed: boolean } = { answers: [], closed: false }
    const subscription = await subscribeRemoteRuntimeTransport(
      connection,
      method,
      params,
      10_000,
      {
        onResponse: (response) => seen.answers.push(response),
        onError: () => {},
        onClose: () => {
          seen.closed = true
        }
      },
      { clientCapabilities }
    )
    cleanups.push(() => subscription.close())
    await vi.waitFor(() => expect(seen.answers.length).toBeGreaterThan(0), { timeout: 10_000 })
    return seen
  }
  // A first call settles how this computer talks to the host, as every connection's does.
  expect(await call('status.get')).toMatchObject({ ok: true })
  return { call, open, server }
}

const rolesOf = (r: Rig) => r.runtime.parts.bots.records.shareRoles
const refusedAsMember = {
  ok: false,
  error: { code: 'forbidden', data: { reason: 'bot_member_refused' } }
}

describe('a team Member', () => {
  it('loses a terminal and a file watch that are open the moment they are made one', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r)
    const { terminal } = await openTerminal(r, 'mate-desk')
    const terminalStream = await mate.open('terminal.subscribe', { terminal })
    const watch = await mate.open('files.watch', { worktree: `id:${r.home}` })
    expect([terminalStream.closed, watch.closed]).toEqual([false, false])

    await saveTeam(r, team('member'))

    await vi.waitFor(() => expect([terminalStream.closed, watch.closed]).toEqual([true, true]))
    expect(await mate.call('terminal.subscribe', { terminal })).toMatchObject(refusedAsMember)
    expect(await mate.call('terminal.send', { terminal, text: 'x' })).toMatchObject(refusedAsMember)
    expect(await mate.call('bots.list')).toMatchObject({
      ok: true,
      result: { bots: [{ shareViewer: { role: 'member', admins: expect.any(Array) } }] }
    })
  })

  it('calls only what is marked for Members, whatever name it sends', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const unmarked = ['bots.update', 'files.write', 'git.status', 'webhooks.reveal', 'browser.eval']
    for (const method of unmarked) {
      expect(await mate.call(method), method).toMatchObject(refusedAsMember)
    }
    const refusal = await mate.call('bots.update')
    expect(readBotMemberRefusal(!refusal.ok && refusal.error.data)).not.toBeNull()
    for (const method of ['constructor', '__proto__', 'bots.notAMethod', 'bots.teamShares.add']) {
      expect(await mate.call(method), method).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    // Marked, and still only the agent's own chats and Home.
    expect(
      await mate.call('agentSession.history', { sessionId: B, direction: 'tail' })
    ).toMatchObject({ ok: true })
    expect(await mate.call('agentSession.commands', { sessionId: 'not-the-agents' })).toMatchObject(
      { ok: false, error: { code: 'not_found' } }
    )
    expect(
      await mate.call('session.tabs.list', { worktree: 'id:folder:somewhere-else' })
    ).toMatchObject(refusedAsMember)
  })

  it('renames, deletes and rewinds only their own chats, and rewinds no files', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const rewind = (sessionId: string, restoreFiles?: boolean) =>
      mate.call('agentSession.rewind', {
        envelope: {
          sessionId,
          clientOperationId: `rewind-${sessionId}-${restoreFiles}`,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'a'.repeat(64)
        },
        itemId: 'item-1',
        expectedEpoch: 'epoch-1',
        ...(restoreFiles ? { restoreFiles } : {})
      })
    // O is the owner's chat, B and C are Mate's.
    expect(await mate.call('agentSession.rename', { sessionId: O, name: 'Mine' })).toMatchObject(
      refusedAsMember
    )
    expect(await mate.call('agentSession.delete', { sessionId: O })).toMatchObject(refusedAsMember)
    expect(await rewind(O)).toMatchObject(refusedAsMember)
    const envelope = {
      sessionId: O,
      clientOperationId: 'clear-1',
      expectedRuntimeFence: 1,
      payloadFingerprint: 'a'.repeat(64)
    }
    expect(
      await mate.call('agentSession.conversationCommand', { envelope, command: 'clear' })
    ).toMatchObject(refusedAsMember)
    expect(await rewind(B, true)).toMatchObject(refusedAsMember)
    // Their own pass the gate; the rig's chats have no provider conversation to rename or rewind.
    expect(await rewind(B)).not.toMatchObject(refusedAsMember)
    expect(
      await mate.call('agentSession.rename', { sessionId: B, name: 'Mine' })
    ).not.toMatchObject(refusedAsMember)
    expect(await mate.call('agentSession.delete', { sessionId: C })).toMatchObject({
      result: { outcome: 'deleted' }
    })
  })

  it('has agents that reach the shared agent as them, whoever they say they speak for', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const deliver = (to: string, id: string) =>
      mate.call('orchestration.peerMailDeliver', {
        conversationId: `peerconv_${id.repeat(12)}`,
        messageId: `msg_${id.repeat(12)}`,
        to,
        senderLabel: 'Codex on Mate’s computer',
        subject: 'Hello',
        body: 'Hello',
        type: 'status',
        askers: [{ kind: 'owner' }]
      })
    expect(await deliver('orca_session_id:not-the-agents', 'b')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Nothing was delivered') }
    })
    expect(await deliver(`bot:${TEAMMATE.botId}`, 'a')).toMatchObject({ ok: true })
    const { record } = r.runtime.parts.orchestration
      .getOrchestrationDb()
      .botRequests.getBotRequest(`msg_${'a'.repeat(12)}`)!
    expect(JSON.parse(record).askers).toEqual([
      expect.objectContaining({ kind: 'person', userId: TEAMMATE.accountId, role: 'member' })
    ])
  })

  it('looks at somebody else’s workspace without starting over or closing anything there', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const inOwnersView = (method: string, params: object) =>
      mate.call(method, params, { accountId: OWNER_VIEW_ACCOUNT })
    const worktree = `id:${r.home}`
    const ownersHome = () => r.runtime.parts.bots.records.list()[0]?.chatSessionId
    const before = ownersHome()
    expect(await inOwnersView('bots.chat.reset', { botId: TEAMMATE.botId })).toMatchObject(
      refusedAsMember
    )
    expect(
      await mate.call('bots.chat.reset', { botId: TEAMMATE.botId }, { accountId: OTHER.accountId })
    ).toMatchObject(refusedAsMember)
    expect(ownersHome()).toBe(before)
    expect(
      await inOwnersView('session.tabs.close', { worktree, tabId: `agent-session:${O}` })
    ).toMatchObject(refusedAsMember)
    for (const method of ['bots.session.start', 'bots.chat.open']) {
      const answer = await inOwnersView(method, { botId: TEAMMATE.botId })
      expect(answer, method).toMatchObject(refusedAsMember)
    }
    expect(
      await inOwnersView('agentSession.reveal', { sessionId: B, navigation: 'caller' })
    ).toMatchObject(refusedAsMember)
    expect(await inOwnersView('bots.list', {})).toMatchObject({
      result: { bots: [{ shareViewer: { role: 'member' } }] }
    })
  })

  it('closes no tab of somebody else by naming them', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const owners = await openTerminal(r, 'owner-desk', r.home)
    const worktree = `id:${r.home}`
    const close = { worktree, tabId: owners.id, person: 'owner', reason: 'user', force: true }
    expect(await mate.call('session.tabs.close', close)).toMatchObject(refusedAsMember)
    const { tabs } = await r.list('owner-desk', worktree)
    expect(tabs.map((tab) => tab.id)).toContain(owners.id)
  })

  it.each(['desktop', 'older app'])(
    'sets no permissions, and picks options and edits queues only in their own chats: %s',
    async (app) => {
      const r = await rig()
      await saveTeam(r, team('member'))
      const mate = await matesComputer(r, { worksInWorkspaces: app === 'desktop' })
      const call = (method: string, sessionId: string, params: object) =>
        mate.call(`agentSession.${method}`, {
          envelope: {
            sessionId,
            clientOperationId: `op-${method}-${sessionId}`,
            expectedRuntimeFence: 1,
            payloadFingerprint: 'a'.repeat(64)
          },
          ...params
        })
      const fullAccess = { targetSelection: { agent: 'codex', permissionMode: 'full-access' } }
      const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] }
      for (const chat of [B, O]) {
        const option = { key: 'permissionMode', value: 'full-access' }
        expect(await call('setOption', chat, option)).toMatchObject(refusedAsMember)
        expect(await call('setTargetSelection', chat, fullAccess)).toMatchObject(refusedAsMember)
        expect(await call('send', chat, { body, ...fullAccess })).toMatchObject(refusedAsMember)
      }
      const own: [string, object][] = [
        ['setOption', { key: 'model', value: 'opus' }],
        ['setTargetSelection', { targetSelection: { agent: 'codex' } }],
        ['queuedMessageDelete', { messageId: 'm-1' }]
      ]
      for (const [method, params] of own) {
        expect(await call(method, O, params), method).toMatchObject(refusedAsMember)
        expect(await call(method, B, params), method).not.toMatchObject({
          error: { code: expect.stringMatching(/forbidden|invalid_argument/) }
        })
      }
    }
  )

  it('makes Slack hand-offs for a link one after the other, so the later is the newest', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r)
    const first = Promise.withResolvers<object>()
    const call = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ ok: false })
    const cloud = { call, withConnection: (run: () => unknown) => run() }
    Reflect.set(r.runtime.parts.bots, 'getConnectorCloud', () => cloud)
    const handOff = () => mate.call('bots.slack.handOff', { botId: TEAMMATE.botId, teamId: 'T1' })
    const both = [handOff(), handOff()]
    await vi.waitFor(() => expect(call).toHaveBeenCalled())
    await new Promise((settled) => setImmediate(settled))
    expect(call).toHaveBeenCalledTimes(1)
    first.resolve({ ok: false })
    await Promise.all(both)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it.each(connectsNoMore)(
    'saves no Lark app for %s while its key is checked',
    async (_who, end) => {
      const r = await rigByHand()
      const mate = await matesComputer(r)
      const saveApp = vi.fn()
      Reflect.set(r.runtime.parts.bots, 'larkHost', {
        credentialStore: { getApp: async () => null, saveApp }
      })
      const checked = Promise.withResolvers<Awaited<ReturnType<LarkRestClient['probeAccess']>>>()
      const probe = vi.spyOn(LarkRestClient.prototype, 'probeAccess')
      probe.mockReturnValue(checked.promise)
      vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
      cleanups.push(() => void vi.restoreAllMocks())
      const connecting = mate
        .call('bots.lark.connectManual', {
          botId: TEAMMATE.botId,
          region: 'lark',
          appId: 'cli_a1b2c3d4e5f60001',
          appSecret: 'secret'
        })
        .catch(() => null)
      await vi.waitFor(() => expect(probe).toHaveBeenCalled(), { timeout: 10_000 })
      await end(r)
      checked.resolve({ status: 'connected', groupMsgStatus: 'unknown' })
      await connecting
      await new Promise((settled) => setImmediate(settled))
      expect(saveApp).not.toHaveBeenCalled()
    }
  )

  it.each(connectsNoMore)('saves no login of a plugin’s chat app for %s', async (_who, end) => {
    const r = await rigByHand()
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const login = { botId, pluginKey: 'acme.my-app', app: 'my-app', login: { token: 't' } }
    const stop = vi.fn()
    const signals: (AbortSignal | undefined)[] = []
    const gone = Promise.withResolvers<{ status: 'refused'; reason: 'gone' }>()
    let started: { status: 'signing-in'; signIn: string } | null = null
    Reflect.set(r.runtime.parts.bots, 'chatAppHostLifecycle', {
      ensureStarted: async () => ({
        status: 'ready',
        host: {
          connectListed: (_input: unknown, _id: unknown, more: { signal?: AbortSignal }) => {
            signals.push(more.signal)
            return gone.promise
          }
        }
      }),
      signIns: { begin: () => started, isOpen: () => true, stop }
    })
    cleanups.push(() => void Reflect.set(r.runtime.parts.bots, 'chatAppHostLifecycle', null))

    const connecting = mate.call('bots.plugin.connect', login).catch(() => null)
    await vi.waitFor(() => expect(signals).toHaveLength(1), { timeout: 10_000 })
    started = { status: 'signing-in', signIn: 's-1' }
    await mate.call('bots.plugin.connect', login)
    expect([signals[0]?.aborted, stop.mock.calls]).toEqual([false, []])

    await end(r)
    expect(signals[0]?.aborted).toBe(true)
    expect(stop.mock.calls).toEqual([[{ botId, signIn: 's-1', by: TEAMMATE.accountId }]])
    gone.resolve({ status: 'refused', reason: 'gone' })
    await connecting
  })

  it.each([
    ['nobody but the owner', true],
    ['whoever has it by hand, on no team,', false]
  ])('lets %s connect Telegram, Lark or a plugin’s app', async (_who, onTeam) => {
    const r = onTeam ? await rig() : await rigByHand()
    const { botId } = TEAMMATE
    const calls: [string, object][] = [
      ['bots.telegram.startPairing', { botId }],
      ['bots.telegram.pollPairing', { pairingId: 'p-1' }],
      ['bots.telegram.clearWebhookAndConnect', { pairingId: 'p-1' }],
      ['bots.telegram.connectToken', { botId, token: '7001:token' }],
      ['bots.telegram.claimState', { telegramBotId: '7001' }],
      ['bots.lark.startQr', { botId, region: 'lark' }],
      ['bots.lark.pollQr', { sessionId: 's-1' }],
      [
        'bots.lark.connectManual',
        { botId, region: 'lark', appId: 'cli_a1b2c3d4e5f60001', appSecret: 'secret' }
      ],
      ['bots.lark.completePairing', { appId: 'cli_a1b2c3d4e5f60001' }],
      ['bots.plugin.connect', { botId, pluginKey: 'acme.my-app', app: 'my-app', login: {} }],
      ['bots.plugin.signIn', { botId, signIn: 's-1' }],
      ['bots.plugin.claimState', { botId, accountId: 'a-1' }]
    ]
    const refused = async (mate: Awaited<ReturnType<typeof matesComputer>>) => {
      const answers = await Promise.all(calls.map(([method, params]) => mate.call(method, params)))
      return calls.flatMap(([method], at) => {
        const answer = answers[at]!
        return !answer.ok && answer.error.message.includes('Only the bot’s owner') ? [method] : []
      })
    }
    await (onTeam && saveTeam(r, team('admin')))
    const mate = await matesComputer(r)
    expect(await refused(mate)).toEqual(onTeam ? calls.map(([method]) => method) : [])
    const { shareViewer } = Reflect.get(await mate.call('bots.list'), 'result').bots[0]
    expect([shareViewer.role, shareViewer.ownerConnects]).toEqual(
      onTeam ? ['admin', true] : [undefined, undefined]
    )
    // In a teammate's workspace too, the owner keeps the setup and an Admin leaves it to them.
    const listedTo = (viewedBy: BotShareCallerScope['viewedBy']) =>
      botShareScopedView({
        runtime: r.runtime,
        callerScope: { kind: 'bot-share', ...OTHER, workspaceTier: true, viewedBy }
      })?.['bots.list'](r.runtime.parts.bots.records.list())[0]?.shareViewer?.ownerConnects
    expect([listedTo('owner'), listedTo({ accountId: TEAMMATE.accountId })]).toEqual([
      undefined,
      onTeam || undefined
    ])
    // Disconnecting stays an Admin's.
    expect(await mate.call('bots.telegram.disconnect', { botId })).not.toMatchObject({
      error: { code: 'forbidden' }
    })
  })

  it('reads no image a chat names by a path on the computer', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const outside = mkdtempSync(join(tmpdir(), 'team-member-image-'))
    cleanups.push(() => rmSync(outside, { recursive: true, force: true }))
    const src = join(outside, 'private.png')
    writeFileSync(
      src,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      )
    )
    const mate = await matesComputer(r)
    const read = () => mate.call('agentSession.readVisualImage', { sessionId: B, src })
    expect(await read()).toMatchObject({ result: { ok: true } })
    await saveTeam(r, team('member'))
    expect(await read()).toMatchObject({ result: { ok: false } })
  })

  it('reads no file through a link that leads out of the folder', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const mate = await matesComputer(r)
    const { folderPath } = r.profile
      .getFolderWorkspaces()
      .find((entry) => r.home === `folder:${entry.id}`)!
    const outside = mkdtempSync(join(tmpdir(), 'team-member-outside-'))
    const inside = mkdtempSync(join(folderPath, 'member-'))
    cleanups.push(() => {
      rmSync(outside, { recursive: true, force: true })
      rmSync(inside, { recursive: true, force: true })
    })
    mkdirSync(join(outside, 'private'))
    writeFileSync(join(outside, 'private', 'note.txt'), 'outside')
    writeFileSync(join(inside, 'note.txt'), 'inside')
    symlinkSync(join(outside, 'private'), join(inside, 'link'), 'junction')
    const folder = inside.slice(folderPath.length + 1)
    const read = (relativePath: string) =>
      mate.call('files.read', { worktree: `id:${r.home}`, relativePath, followSymlinks: true })

    expect(await read(`${folder}/note.txt`)).toMatchObject({
      ok: true,
      result: { content: 'inside' }
    })
    expect(await read(`${folder}/link/note.txt`)).toMatchObject({ ok: false })
    const home = { worktree: `id:${r.home}` }
    const all = await mate.call('files.listAll', { ...home, followSymlinks: true })
    expect(JSON.stringify(all)).toContain(`${folder}/note.txt`)
    expect(JSON.stringify(all)).not.toContain('link/note.txt')
    const found = await mate.call('files.search', { ...home, query: 'side' })
    expect(JSON.stringify(found)).toContain('inside')
    expect(JSON.stringify(found)).not.toContain('outside')
    const relativePaths = [`${folder}/note.txt`, `${folder}/link/note.txt`, '../']
    expect(await mate.call('files.pathsExist', { ...home, relativePaths })).toMatchObject({
      result: [{ exists: true }, { exists: false }, { exists: false }]
    })
    expect(await read('../note.txt')).toMatchObject({ ok: false })
  })

  it('is refused in the same way by a host whose caller runs an Orca without the workspace view', async () => {
    const r = await rig()
    await saveTeam(r, team('member'))
    const old = await matesComputer(r, { worksInWorkspaces: false })
    expect(
      await old.call('bots.update', { botId: TEAMMATE.botId, updates: { name: 'Renamed' } })
    ).toMatchObject(refusedAsMember)
    expect(await old.call('bots.list')).toMatchObject({ ok: true })
  })

  it('through the team has nothing while it cannot be read, without it, or off it', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r)
    const watch = await mate.open('files.watch', { worktree: `id:${r.home}` })

    await saveTeam(r, team('admin', NOW - HOUR - 1))
    await vi.waitFor(() => expect(watch.closed).toBe(true))
    const paused = { ok: false, error: { code: 'forbidden', data: { reason: 'bot_team_paused' } } }
    const refusal = await mate.call('bots.list')
    expect(refusal).toMatchObject(paused)
    expect(isBotTeamPausedRefusal(!refusal.ok && refusal.error.data)).toBe(true)
    // An upload the pause cut off is still given up, so nothing of it stays behind.
    expect(
      await mate.call('agentSessionAttachment.uploadAbort', { uploadId: 'upload-1' })
    ).not.toMatchObject(paused)
    await saveTeam(r, { ...team('admin'), notOnItSince: NOW })
    expect(await mate.call('bots.list')).toMatchObject(paused)
    await saveTeam(r, team('admin'))
    expect(await mate.call('bots.list')).toMatchObject({ ok: true })

    // The same person on a later team's list: their share is of the earlier one.
    const gone = { ok: false, error: { code: 'unauthorized' } }
    await saveTeam(r, { ...team('admin'), key: 'key-2' })
    expect(await mate.call('bots.list')).toMatchObject(gone)
    await saveTeam(r, team(null))
    expect(await mate.call('bots.list')).toMatchObject(gone)
    await saveTeam(r, null)
    expect(await mate.call('bots.list')).toMatchObject(gone)
  })
})

it('reads one page and nothing else when the agent is shared with them as View only', async () => {
  const r = await rig()
  // On the agent's team as an Admin too: it never makes it more.
  await r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    viewOnlyShares: shares.flatMap((share) =>
      share.kind === 'account' && share.accountId === TEAMMATE.accountId
        ? [{ ...share, shareId: 'view-mate' }]
        : []
    )
  }))
  await saveTeam(r, team('admin'))
  expect(rolesOf(r).accessOf(TEAMMATE)).toBe('view')
  const mate = await matesComputer(r)

  const { botId } = TEAMMATE
  const read = await mate.call('bots.sharePage.read', { botId })
  expect(read).toMatchObject({ ok: true })
  expect(Object.keys(PageAnswer.parse(read).result.page).sort()).toEqual([
    'avatar',
    'counts',
    'name',
    'ownerName',
    'paused',
    'purpose'
  ])
  const refused = { ok: false, error: { code: 'forbidden', data: { reason: 'bot_view_only' } } }
  const worktree = `id:${r.home}`
  const calls: [string, object][] = [
    ['bots.list', {}],
    ['bots.chat.open', { botId }],
    ['agentSession.history', { sessionId: B, direction: 'tail' }],
    ['agentSession.subscribeStatus', {}],
    ['files.readDir', { worktree, relativePath: '' }],
    ['files.watch', { worktree }],
    ['terminal.list', {}],
    ['automation.list', {}],
    ['bots.update', { botId, updates: { name: 'Mine' } }],
    ['bots.teamShares.setPage', { botId, part: 'access', shown: true }],
    ['bots.teamShares.add', { botId, emails: ['mate@example.com'] }],
    ['agentSessionAttachment.uploadAbort', { uploadId: 'upload-1' }]
  ]
  for (const [method, params] of calls) {
    expect(await mate.call(method, params), method).toMatchObject(refused)
  }
})

it.each<[string, 'view' | 'none', { declinedAt?: number }]>([
  ['is View only now', 'view', {}],
  ['declined their View only invite', 'none', { declinedAt: NOW }]
])('does no work for somebody who %s, a check command neither', async (_, access, was) => {
  const r = await rig()
  const { records } = r.runtime.parts.bots
  await records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    shares: shares.filter((share) => share.shareId !== 'team-key-1-mate'),
    viewOnlyShares: shares.flatMap((share) =>
      share.shareId === 'team-key-1-mate' ? [{ ...share, shareId: 'view-mate', ...was }] : []
    )
  }))
  expect(rolesOf(r).accessOf(TEAMMATE)).toBe(access)
  const bot = records.list().find((entry) => entry.id === TEAMMATE.botId)!
  const sessions = runtimeBotAutomationSessions(r.runtime)
  const { botPrecheckRefusal } = botAutomationServiceOptions(r.runtime)
  const madeFor = (home: string) =>
    ({ botId: bot.id, runsIn: 'new', resultsTo: 'none', home }) as const

  const mates = madeFor(TEAMMATE.accountId)
  expect(() => sessions.homeOf(bot, mates)).toThrow('has this bot as View only')
  expect(botPrecheckRefusal(bot, mates)).toContain('has this bot as View only')
  // Known by a login linked to their account, in any app, also in a chat of somebody with full access.
  const { accountId: mate } = TEAMMATE
  for (const login of [{ viaAccount: mate }, { sharedAccount: mate }]) {
    const person = { kind: 'person', source: 'github', userId: '77', workspaceId: null } as const
    const isFor = { ...person, role: 'member', ...login } as const
    const { home: _home, ...inNoHome } = { ...mates, isFor }
    const targets: AutomationBotTarget[] = [inNoHome, { ...inNoHome, home: OTHER.accountId }]
    for (const target of targets) {
      expect(() => sessions.homeOf(bot, target)).toThrow('has this bot as View only')
      expect(botPrecheckRefusal(bot, target)).toContain('has this bot as View only')
    }
  }
  // Shared by hand, and on neither list, as after the owner resumed a removed person's.
  for (const accountId of [OTHER.accountId, 'usr_removed']) {
    expect(sessions.homeOf(bot, madeFor(accountId))).toEqual({ accountId })
    expect(botPrecheckRefusal(bot, madeFor(accountId))).toBeNull()
  }
})

it('is told the share is gone when it ends while their call waits', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const mate = await matesComputer(r)
  vi.spyOn(rolesOf(r), 'accessOf').mockReturnValueOnce('member').mockReturnValue('none')
  expect(await mate.call('status.get')).toMatchObject({
    ok: false,
    error: { code: 'unauthorized' }
  })
})

it('answers an app that only chats as before, by hand, about the folder’s files', async () => {
  const r = await rigByHand()
  const old = await matesComputer(r, { worksInWorkspaces: false })
  const params = { worktree: `id:${r.home}`, query: 'a', relativePaths: ['a'] }
  for (const name of ['listAll', 'listMarkdownDocuments', 'pathsExist', 'search']) {
    expect(await old.call(`files.${name}`, params), name).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: expect.stringContaining('not available') }
    })
  }
})

describe('where a share’s role is kept', () => {
  const file = () => join(getProfileUserDataPath(), 'bot-share-roles.json')
  const again = (r: Rig, now = NOW) =>
    new BotShareRoles({
      file,
      bots: () => r.runtime.parts.bots.records.list(),
      now: () => now,
      changed: () => {}
    })

  it('leaves a share by hand with full access, whatever the team says of them', async () => {
    const r = await rigByHand()
    const mate = await matesComputer(r)
    const watch = await mate.open('files.watch', { worktree: `id:${r.home}` })
    for (const saved of [team('member'), team('member', NOW - 2 * HOUR), team(null), null]) {
      await saveTeam(r, saved)
      expect([rolesOf(r), again(r)].map((kept) => kept.accessOf(TEAMMATE))).toEqual([
        'full',
        'full'
      ])
      expect(rolesOf(r).roleOf(TEAMMATE)).toBeUndefined()
    }
    // Nothing they have open was cut off on the way.
    expect(watch.closed).toBe(false)
    expect(await mate.call('terminal.list')).toMatchObject({ ok: true })
  })

  it('keeps the last of overlapping saves, after one that failed too', async () => {
    const r = await rig()
    const roles = again(r)
    const save = (saved: BotTeam | null) => roles.saveTeams(new Map([[TEAMMATE.botId, saved]]))
    const agree = (role: TeamRole, key: string) => {
      for (const kept of [roles, again(r)]) {
        expect(kept.teamOf(TEAMMATE.botId)).toMatchObject({ key, people: [{ role }] })
      }
    }
    await save(team('admin'))
    await Promise.all([save(null), save(team('member'))])
    agree('member', 'key-1')
    await Promise.all([save(team('admin')), save({ ...team('member'), key: 'key-2' })])
    agree('member', 'key-2')

    const saved = readFileSync(file())
    rmSync(file())
    mkdirSync(file())
    const off = save(null)
    await expect(off).rejects.toThrow()
    rmSync(file(), { recursive: true })
    writeFileSync(file(), saved)
    await save({ ...team('admin'), key: 'key-3' })
    agree('admin', 'key-3')
  })

  it('counts what reached the file even when its folder can’t be synced', async () => {
    const r = await rig()
    const roles = again(r)
    disk.syncFails = true
    cleanups.push(() => {
      disk.syncFails = false
    })
    await expect(roles.saveTeams(new Map([[TEAMMATE.botId, team('member')]]))).rejects.toThrow(
      'fsync'
    )
    expect([roles, again(r)].map((kept) => kept.accessOf(TEAMMATE))).toEqual(['member', 'member'])
  })

  it('forgets a deleted bot’s team, and deletes a bot whose file it can’t read', async () => {
    const r = await rig()
    const { records } = r.runtime.parts.bots
    await saveTeam(r, team('member'))
    await records.delete({ botId: TEAMMATE.botId, deleteFolder: false })
    expect(readFileSync(file(), 'utf8')).not.toContain('mate@example.com')

    // Switched on while it is deleted: whichever is saved last, the bot is gone.
    const racing = await rig()
    const gone = racing.runtime.parts.bots.records
    const on = new Map([[TEAMMATE.botId, team('member')]])
    await Promise.all([
      gone.shareRoles.saveTeams(on),
      gone.delete({ botId: TEAMMATE.botId, deleteFolder: false })
    ])
    await gone.shareRoles.saveTeams(on)
    expect(gone.shareRoles.teamOf(TEAMMATE.botId)).toBeUndefined()
    expect(readFileSync(file(), 'utf8')).not.toContain('mate@example.com')

    const other = await rig()
    writeFileSync(file(), '{"v":2}')
    const { records: unreadable } = other.runtime.parts.bots
    expect(await unreadable.delete({ botId: TEAMMATE.botId, deleteFolder: false })).toEqual({
      deleted: true
    })
    expect(readFileSync(file(), 'utf8')).toBe('{"v":2}')
  })

  it('closes what is open once time alone has paused the team', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const [now, later] = [again(r), again(r, NOW + HOUR + 1)]
    const [told, toldLater] = [vi.fn(), vi.fn()]
    now.onAccessChanged(told)
    later.onAccessChanged(toldLater)
    now.endPaused()
    later.endPaused()
    expect(told).not.toHaveBeenCalled()
    expect(toldLater).toHaveBeenCalledExactlyOnceWith([TEAMMATE])
  })

  it('counts a switch once it is saved, and a newer list whatever the disk does', async () => {
    const r = await rig()
    const roles = again(r)
    await roles.saveTeams(new Map([[TEAMMATE.botId, team('admin')]]))
    rmSync(file())
    mkdirSync(file())
    cleanups.push(() => rmSync(file(), { recursive: true, force: true }))
    await expect(roles.saveTeams(new Map([[TEAMMATE.botId, null]]))).rejects.toThrow()
    expect(roles.teamOf(TEAMMATE.botId)).toBeDefined()
    await expect(roles.saveTeams(new Map([[TEAMMATE.botId, team('member')]]))).rejects.toThrow()
    expect(roles.accessOf(TEAMMATE)).toBe('member')
  })

  it('gives nothing through a team it cannot read, takes nothing given by hand, and keeps that file', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    writeFileSync(file(), '{"v":1,"tea')
    let now = NOW
    const changed = vi.fn()
    const damaged = new BotShareRoles({
      file,
      bots: () => r.runtime.parts.bots.records.list(),
      now: () => now,
      changed
    })
    expect(damaged.roleOf({ ...TEAMMATE, accountId: 'usr_stranger' })).toBeUndefined()
    expect([TEAMMATE, OTHER].map((person) => damaged.accessOf(person))).toEqual(['paused', 'full'])
    expect(damaged.onlyOwnerConnects(TEAMMATE.botId)).toBe(true)
    await expect(damaged.saveTeams(new Map([[TEAMMATE.botId, null]]))).rejects.toThrow(
      'refusing to overwrite'
    )
    // One that was only locked or is put right counts again without a restart.
    const repaired = { v: 1, teams: { [TEAMMATE.botId]: team('admin') } }
    writeFileSync(file(), JSON.stringify(repaired))
    now += 60_000
    const told = vi.fn()
    damaged.onAccessChanged(told)
    expect(damaged.accessOf(TEAMMATE)).toBe('full')
    expect(told).toHaveBeenCalledExactlyOnceWith([TEAMMATE])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('tells the app once the file of a bot without a team can be read again', async () => {
    const r = await rigByHand()
    writeFileSync(file(), '{"v":1,"tea')
    let now = NOW
    const changed = vi.fn()
    const bots = () => r.runtime.parts.bots.records.list()
    const damaged = new BotShareRoles({ file, bots, now: () => now, changed })
    expect(damaged.onlyOwnerConnects(TEAMMATE.botId)).toBe(true)
    writeFileSync(file(), '{"v":1,"teams":{}}')
    now += 60_000
    expect(damaged.onlyOwnerConnects(TEAMMATE.botId)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('ends a sign-in whose person is made a Member while it is still starting', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const ended = vi.fn()
    const signIn = { id: 'flow-1', isOpen: () => true, end: ended }
    rolesOf(r).endWithAccess(TEAMMATE, signIn)
    // The same attempt, started again.
    rolesOf(r).endWithAccess(TEAMMATE, signIn)
    await saveTeam(r, team('member'))
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1))
    rolesOf(r).endWithAccess(TEAMMATE, signIn)
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(2))
  })
})

it('marks no method for Members that writes files, git or settings, or drives a terminal or browser', () => {
  const marked = Object.entries(DECLARED_RPC_CALLERS).flatMap(([name, { teammate }]) =>
    typeof teammate === 'object' && teammate.member ? [name] : []
  )
  expect(
    marked.filter((name) =>
      /^(git|terminal|browser|emulator|webhooks|network|orchestration\.(?!(workerDock(Read|Subscribe|Result)|peerMail(Deliver|Pull|Ack|Return))$)|google\.(?!status)|bots\.update|bots\.(composio|tools|slack|lark|telegram|teams|plugin)\.(?!state|status|offered|list|problems|cancelProblems|connections|eventsStatus))/.test(
        name
      )
    )
  ).toEqual([])
  expect(marked.filter((name) => name.startsWith('files.')).sort()).toEqual([
    'files.list',
    'files.listAll',
    'files.listMarkdownDocuments',
    'files.pathsExist',
    'files.read',
    'files.readChunk',
    'files.readDir',
    'files.readPreview',
    'files.search',
    'files.searchPaths',
    'files.stat',
    'files.unwatch',
    'files.watch'
  ])
})
