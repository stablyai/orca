// A bot shared with a whole team, and a teammate's computer connected to its host over a real socket.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotShareLevel, BotTeam, TeamRole } from '#shared/bots/sharing/bot-share-role'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { rig as rigByHand, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

export const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await settleTeammateRig()
})

// ast-grep-ignore: test-no-wall-clock -- the host under test reads the real clock, and a list read now counts for an hour either way.
export const NOW = Date.now()

/** The bot's team, with Mate on it in this role; null: Mate isn't on it. */
export const team = (role: TeamRole | null, readAt = NOW): BotTeam => ({
  key: 'key-1',
  orgId: 'org-1',
  teamName: 'Acme',
  ownerId: 'usr_owner',
  readAt,
  people: role ? [{ accountId: TEAMMATE.accountId, email: 'mate@example.com', role }] : []
})
export const saveTeam = (r: Rig, saved: BotTeam | null) =>
  rolesOf(r).saveTeams(new Map([[TEAMMATE.botId, saved]]))

/** Mate's own level, as the owner picks it; undefined: none of their own. */
export const setLevel = (r: Rig, level: BotShareLevel | undefined) =>
  r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    shares: shares.map((share) =>
      share.kind === 'account' && share.accountId === TEAMMATE.accountId
        ? { ...share, level }
        : share
    )
  }))

/** Mate has the bot through the team, Other by hand. */
export async function rig() {
  const r = await rigByHand()
  await r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
    shares: shares.map((share) =>
      share.shareId === `share-${TEAMMATE.accountId}`
        ? { ...share, shareId: 'team-key-1-mate', level: undefined }
        : share
    )
  }))
  return r
}

export type Rig = Awaited<ReturnType<typeof rigByHand>>

/** Mate's own computer, connected to the host over a real socket with its share key. */
export async function matesComputer(r: Rig, { worksInWorkspaces = true } = {}) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'team-member-role-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: r.runtime,
    userDataPath,
    // Why: servers that share a runtime and a pid get the same Windows pipe name.
    pid: process.pid + cleanups.length,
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
    acceptedShareId: r.runtime.parts.bots.records
      .list()
      .find((bot) => bot.id === TEAMMATE.botId)
      ?.shares?.find((share) => share.kind === 'account' && share.accountId === TEAMMATE.accountId)
      ?.shareId,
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

export const rolesOf = (r: Rig) => r.runtime.parts.bots.records.shareRoles

export const refusedAsMember = {
  ok: false,
  error: { code: 'forbidden', data: { reason: 'bot_member_refused' } }
}
