// A team Member uses a shared agent and cannot change it or reach the owner's computer, through the
// host's real sockets, dispatcher, runtime and stores. What this catches is somebody getting access
// their team took away.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotShareOrigin } from '#shared/bots/sharing/bot-share-role'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { DECLARED_RPC_CALLERS } from '../../runtime/rpc/callers/declared-rpc-callers.generated'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { BotShareRoles } from './bot-share-roles'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { B, C, O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

withTeamSharingOn()
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await settleTeammateRig()
})

const TIMEOUT = 30_000
const SHARE = `share-${TEAMMATE.accountId}`
const MEMBER: BotShareOrigin = { from: 'team', orgId: 'org-1', role: 'member' }
const ADMIN: BotShareOrigin = { from: 'team', orgId: 'org-1', role: 'admin' }

type Rig = Awaited<ReturnType<typeof rig>>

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
  const { deviceId } = await server.getBotShareDevices()!.add({
    ...TEAMMATE,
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
  const call = (method: string, params: unknown = {}) =>
    sendRemoteRuntimeRequestOnSocket(
      connection,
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
  it(
    'loses a terminal and a file watch that are open the moment they are made one',
    async () => {
      const r = await rig()
      startTerminalsOnTheHost(r)
      await rolesOf(r).save({ [SHARE]: ADMIN })
      const mate = await matesComputer(r)
      const { terminal } = await openTerminal(r, 'mate-desk')
      const terminalStream = await mate.open('terminal.subscribe', { terminal })
      const watch = await mate.open('files.watch', { worktree: `id:${r.home}` })
      expect([terminalStream.closed, watch.closed]).toEqual([false, false])

      await rolesOf(r).save({ [SHARE]: MEMBER })

      await vi.waitFor(() => expect([terminalStream.closed, watch.closed]).toEqual([true, true]))
      expect(await mate.call('terminal.subscribe', { terminal })).toMatchObject(refusedAsMember)
      expect(await mate.call('terminal.send', { terminal, text: 'x' })).toMatchObject(
        refusedAsMember
      )
      expect(await mate.call('bots.list')).toMatchObject({
        ok: true,
        result: { bots: [{ shareViewer: { role: 'member', admins: expect.any(Array) } }] }
      })
    },
    TIMEOUT
  )

  it(
    'calls only what is marked for Members, whatever name it sends',
    async () => {
      const r = await rig()
      await rolesOf(r).save({ [SHARE]: MEMBER })
      const mate = await matesComputer(r)
      const unmarked = [
        'bots.update',
        'files.write',
        'git.status',
        'webhooks.reveal',
        'browser.eval'
      ]
      for (const method of unmarked) {
        expect(await mate.call(method), method).toMatchObject(refusedAsMember)
      }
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
      expect(
        await mate.call('agentSession.commands', { sessionId: 'not-the-agents' })
      ).toMatchObject({ ok: false, error: { code: 'not_found' } })
      expect(
        await mate.call('session.tabs.list', { worktree: 'id:folder:somewhere-else' })
      ).toMatchObject({ ok: false, error: { code: 'not_found' } })
    },
    TIMEOUT
  )

  it('renames, deletes and rewinds only their own chats, and rewinds no files', async () => {
    const r = await rig()
    await rolesOf(r).save({ [SHARE]: MEMBER })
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
    await rolesOf(r).save({ [SHARE]: MEMBER })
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

  it('reads no file through a link that leads out of the folder', async () => {
    const r = await rig()
    await rolesOf(r).save({ [SHARE]: MEMBER })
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
    await rolesOf(r).save({ [SHARE]: MEMBER })
    const old = await matesComputer(r, { worksInWorkspaces: false })
    expect(
      await old.call('bots.update', { botId: TEAMMATE.botId, updates: { name: 'Renamed' } })
    ).toMatchObject(refusedAsMember)
    expect(await old.call('bots.list')).toMatchObject({ ok: true })
  })

  it('has nothing while the team cannot be read, and everything back after', async () => {
    const r = await rig()
    await rolesOf(r).save({ [SHARE]: { ...ADMIN, paused: true } })
    const mate = await matesComputer(r)
    expect(await mate.call('bots.list')).toMatchObject({
      ok: false,
      error: { code: 'forbidden', data: { reason: 'bot_team_paused' } }
    })
    await rolesOf(r).save({ [SHARE]: ADMIN })
    expect(await mate.call('bots.list')).toMatchObject({ ok: true })
  })
})

describe('where a share’s role is kept', () => {
  const file = () => join(getProfileUserDataPath(), 'bot-share-roles.json')
  const again = (r: Rig) =>
    new BotShareRoles({ file, bots: () => r.runtime.parts.bots.records.list(), changed: () => {} })

  it('leaves a share from before roles as it was, and remembers one by hand under a team role', async () => {
    const r = await rig()
    expect(rolesOf(r).accessOf(TEAMMATE)).toBe('full')
    const mate = await matesComputer(r)
    expect(await mate.call('terminal.list')).toMatchObject({ ok: true })

    await rolesOf(r).save({ [SHARE]: { ...MEMBER, byHandBefore: true } })
    expect(again(r).accessOf(TEAMMATE)).toBe('member')
    expect(again(r).originOf(SHARE)?.byHandBefore).toBe(true)
    // A list that can't be read never gives them more than they had.
    await rolesOf(r).save({ [SHARE]: { ...MEMBER, byHandBefore: true, paused: true } })
    expect(again(r).accessOf(TEAMMATE)).toBe('member')
    await rolesOf(r).save({ [SHARE]: null })
    expect(again(r).accessOf(TEAMMATE)).toBe('full')
  })

  it('gives nobody more than a Member’s access from a file it cannot read, and keeps that file', async () => {
    const r = await rig()
    await rolesOf(r).save({ [SHARE]: ADMIN })
    writeFileSync(file(), '{"v":1,"sha')
    const damaged = again(r)
    expect(damaged.accessOf(TEAMMATE)).toBe('member')
    await expect(damaged.save({ [SHARE]: ADMIN })).rejects.toThrow('refusing to overwrite')
  })

  it('ends a sign-in whose person is made a Member while it is still starting', async () => {
    const r = await rig()
    const ended = vi.fn()
    rolesOf(r).endWithAccess(TEAMMATE, ended)
    await rolesOf(r).save({ [SHARE]: MEMBER })
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1))
    rolesOf(r).endWithAccess(TEAMMATE, ended)
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(2))
  })
})

it('marks no method for Members that writes files, git or settings, or drives a terminal or browser', () => {
  const marked = Object.entries(DECLARED_RPC_CALLERS).flatMap(([name, { teammate }]) =>
    typeof teammate === 'object' && teammate.member ? [name] : []
  )
  expect(
    marked.filter((name) =>
      /^(git|terminal|browser|emulator|webhooks|network|orchestration\.(?!(workerDock(Read|Subscribe|Result)|peerMail(Deliver|Pull|Ack|Return))$)|google\.(?!status)|bots\.update|bots\.(composio|tools|slack|lark|telegram|teams)\.(?!state|status|list|problems|connections|eventsStatus))/.test(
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
