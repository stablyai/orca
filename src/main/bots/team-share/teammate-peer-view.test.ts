// A teammate's connection that names another teammate's workspace acts there as the owner's window view
// does: through the host's real socket handler, dispatcher, runtime, chat host and store. Its acts land
// in that teammate's list as the viewer's own; the owner's tab list, picks and window stay as they were.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { OTHER, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { peerViewEnded } from './teammate-peer-view-request'
import { peerViewDeviceOfSocket } from './teammate-view-caller'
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
    userDataPath: mkdtempSync(join(tmpdir(), 'teammate-peer-view-'))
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
