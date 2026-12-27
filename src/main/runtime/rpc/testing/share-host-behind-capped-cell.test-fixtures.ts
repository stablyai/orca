// A real host whose agents are shared with teammates, behind a stand-in Relay cell that admits only so
// many connections to it at once and answers the rest 4429, as the real cell does.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { vi } from 'vitest'
import { SHARE_SCOPED } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import type { Bot } from '../../../../shared/bot-types'
import { MOBILE_RELAY_CLOSE_CODE } from '../../../../shared/remote-runtime/relay/mobile-relay-close-codes'
import type { DeviceCredentialInstalled } from '../../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import { hashRelayCredential } from '../../../../shared/remote-runtime/relay/relay-credential-hash'
import { deriveRelayHostId } from '../../mobile-cloud-relay/director/relay-http-client'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineStreamingMethod } from '../core'
import { PAIRING_METHODS } from '../methods/pairing/pairing'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../server/runtime-rpc'
import { CloudRelayTransport } from '../transports/relay-transport'
import { burst, ticks } from './one-link-burst-streams.test-fixtures'
import { startRelayProtocolCellStandIn } from './relay-protocol-cell-stand-in'

const FAR_FUTURE = 4_102_444_800_000

// Sends more than a connection may have waiting, all at once. Named as a stream a teammate may open.
const overflow = defineStreamingMethod({
  name: 'runtime.clientEvents.subscribe',
  permission: 'workspace',
  share: SHARE_SCOPED,
  callers: { phone: 'paired-desktop', teammate: { class: 'filtered', hostWindow: 'none' } },
  params: null,
  handler: async (_params, { sendBinary }) => {
    for (let index = 0; index < 32; index += 1) {
      sendBinary?.(new Uint8Array(4 * 1024 * 1024))
    }
  }
})

export type TestShare = {
  shareId: string
  botId: string
  accountId: string
  deviceId: string
  key: nacl.SignKeyPair
  inviteToken: string
}

type ShareCredential = { share: TestShare; inviteSpent: boolean; resumeHash: string | null }

export async function startShareHostBehindCappedCell(
  cleanups: (() => Promise<void> | void)[],
  options: {
    bots: readonly string[]
    accounts: readonly string[]
    capacity: number
  }
) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-share-host-'))
  const runtime = new OrcaRuntimeService()
  const granted = new Set<string>()
  const grantOf = (botId: string, accountId: string) => `${botId}/${accountId}`
  vi.spyOn(runtime.bots, 'list').mockImplementation(() => {
    const bots = options.bots.map((id) => ({
      id,
      shares: options.accounts
        .filter((accountId) => granted.has(grantOf(id, accountId)))
        .map((accountId) => ({
          kind: 'account',
          accountId,
          shareId: `${id}-${accountId}`,
          addedAt: 1
        }))
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the share checks read only a bot's id and shares.
    return bots as unknown as Bot[]
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...PAIRING_METHODS, burst, ticks, overflow]
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const relayHostId = deriveRelayHostId(server.getE2EEKeypair()!.publicKey)
  const hostPublicKeyB64 = Buffer.from(server.getE2EEKeypair()!.publicKey).toString('base64')
  const credentials: ShareCredential[] = []
  for (const accountId of options.accounts) {
    for (const botId of options.bots) {
      const key = nacl.sign.keyPair()
      const { deviceId } = await server.getBotShareDevices()!.add({
        botId,
        accountId,
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
      })
      granted.add(grantOf(botId, accountId))
      const inviteToken = Buffer.from(nacl.randomBytes(32)).toString('base64url')
      const share = {
        shareId: `${botId}-${accountId}`,
        botId,
        accountId,
        deviceId,
        key,
        inviteToken
      }
      credentials.push({ share, inviteSpent: false, resumeHash: null })
    }
  }

  const relay = {
    v: 1 as const,
    directorUrl: 'https://relay.test',
    cellUrl: 'https://cell.test',
    assignmentEpoch: 1,
    relayHostId,
    e2eeFraming: 2 as const
  }
  const installs = new Map<string, DeviceCredentialInstalled>()
  // Which Relay device each connection was admitted for: a credential is installed for that one only.
  const deviceOfConnection = new Map<string, string>()
  const renewedFor: string[] = []
  server.setMobileRelayPairingProvider({
    createPairingRelay: () => Promise.reject(new Error('not in this test')),
    onDeviceRevokeQueued: () => {},
    provisionRelay: async (context, params) => {
      const installed: DeviceCredentialInstalled = {
        v: 1,
        reqId: params.reqId,
        authorizationMode: 'relay-basis',
        currentVersion: 1,
        resumeExpiresAt: FAR_FUTURE
      }
      const basis = context.transport.transport === 'relay' ? context.transport.basisConnId : ''
      const held = credentials.find((c) => c.share.deviceId === deviceOfConnection.get(basis))!
      held.resumeHash = params.newResumeTokenHash
      held.inviteSpent = true
      installs.set(params.reqId, installed)
      return installed
    },
    getEndpoints: async (context, params) => {
      const installed = params.installReqId ? installs.get(params.installReqId) : undefined
      if (params.resumeConfirmReqId && context.transport.transport === 'relay') {
        renewedFor.push(deviceOfConnection.get(context.transport.basisConnId)!)
      }
      return {
        v: 1,
        relay,
        ...(params.installReqId
          ? {
              installStatus: installed
                ? { v: 1, reqId: params.installReqId, state: 'committed', result: installed }
                : { v: 1, reqId: params.installReqId, state: 'not-found' }
            }
          : {}),
        ...(params.resumeConfirmReqId
          ? {
              resumeConfirmation: {
                v: 1,
                reqId: params.resumeConfirmReqId,
                currentVersion: 1,
                acceptedAs: 'current',
                renewed: true,
                resumeExpiresAt: FAR_FUTURE
              }
            }
          : {})
      }
    }
  })

  const cellState = { hostOffline: false, capacity: options.capacity }
  const open = new Set<string>()
  const dials: { at: number; code: number | null }[] = []
  let peakOpen = 0
  let connections = 0
  let transport: CloudRelayTransport | null = null
  const answer = (code: number) => {
    dials.push({ at: performance.now(), code })
    return { closeCode: code }
  }
  const cell = await startRelayProtocolCellStandIn({
    admit: (credential) => {
      const held = credentials.find(
        (c) =>
          (!c.inviteSpent && c.share.inviteToken === credential) ||
          c.resumeHash === hashRelayCredential(credential)
      )
      if (!held || !transport) {
        return answer(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL)
      }
      if (cellState.hostOffline) {
        return answer(MOBILE_RELAY_CLOSE_CODE.HOST_OFFLINE)
      }
      if (open.size >= cellState.capacity) {
        return answer(MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED)
      }
      const kind = held.share.inviteToken === credential ? 'invite' : 'resume'
      const connId = `connection-${++connections}`
      dials.push({ at: performance.now(), code: null })
      open.add(connId)
      peakOpen = Math.max(peakOpen, open.size)
      deviceOfConnection.set(connId, held.share.deviceId)
      void transport
        .openConnection({
          connId,
          connTicket: 'A'.repeat(43),
          kind,
          relayDeviceId: held.share.deviceId,
          attachDeadlineMs: 5_000
        })
        .catch(() => {})
      const hello = { type: 'relay-hello' as const, ok: true as const, leaseExpiresAt: FAR_FUTURE }
      return {
        connId,
        hello:
          kind === 'invite'
            ? { ...hello, credentialKind: 'invite' }
            : {
                ...hello,
                credentialKind: 'resume',
                acceptedCredentialVersion: 1,
                acceptedAs: 'current',
                resumeExpiresAt: FAR_FUTURE
              }
      }
    }
  })
  cleanups.push(() => cell.close())
  const hostTransport = new CloudRelayTransport({
    cellUrl: cell.url.replace('ws:', 'http:'),
    relayHostId,
    generation: 1,
    onConnectionClosed: (connId) => void open.delete(connId)
  })
  transport = hostTransport
  server
    .getMobileSocketWiring()!
    .attachTransport(hostTransport, (socket) => hostTransport.metadataFor(socket))
  await hostTransport.start()
  cleanups.push(() => hostTransport.stop())

  return {
    server,
    cell,
    cellState,
    relay,
    hostPublicKeyB64,
    shares: credentials.map((c) => c.share),
    openLinks: () => open.size,
    peakLinks: () => peakOpen,
    dials,
    renewedFor,
    /** The owner stops sharing `botId` with `accountId`, as their Orca does it. */
    revoke: async (botId: string, accountId: string) => {
      granted.delete(grantOf(botId, accountId))
      await server.revokeBotShareDevices(botId, accountId)
    }
  }
}
