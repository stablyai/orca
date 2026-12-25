// A teammate's phone that accepted a shared agent with its own sign-in reaches chat and nothing else,
// whatever it claims: through the delivery's own schema, the accept, the saved device file and the
// host's real socket handler and dispatcher.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { SHARE_SELF } from '../../../shared/bots/bot-share-rpc-methods'
import { ShareAcceptDelivery } from '../../../shared/connector-share-contract'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { denyRpcMethodForCaller } from '../../runtime/rpc/callers/rpc-caller-scope'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { mintBotShareOffer } from '../../runtime/rpc/server/pairing/bot-share-offer'
import {
  botShareCallerScopeOf,
  botSharePrincipalOf
} from '../../runtime/rpc/server/pairing/device-principal'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { acceptBotShare } from '../sharing/bot-team-share-deliveries'
import { O, OTHER, rig, settleTeammateRig, SHARED, TEAMMATE } from './teammate-tabs.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

const ALL_RPC_METHODS = await loadAllRpcMethods()

withTeamSharingOn()
afterEach(settleTeammateRig)

const signKey = () => Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
const boxKey = () => Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
const tempDir = () => mkdtempSync(join(tmpdir(), 'orca-phone-chat-'))
const EVERY_CLAIM = remoteRuntimeClientCapabilities([
  ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
  BOTS_SHARE_WORKSPACES_CAPABILITY
])

// By hand, so a method added to the list (or to the host) is a decision made here too.
const ALLOWED = [
  'agentSession.cancel',
  'agentSession.currentRequests',
  'agentSession.history',
  'agentSession.item',
  'agentSession.modelCatalog',
  'agentSession.options',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessagesResume',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.send',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.subscribe',
  'agentSession.subscribeStatus',
  'agentSession.unsubscribe',
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk',
  'agentSessionAttachment.uploadAbort',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadStart',
  'bots.avatar.read',
  'bots.chat.open',
  'bots.chatTree',
  'bots.chats.pin',
  'bots.list',
  'bots.session.start',
  'pairing.getEndpoints',
  'pairing.provisionRelay',
  'pairing.renewPhonePass',
  'status.get'
]

/** Mate accepts on a device: the delivery as the cloud sends it, to its saved row. */
async function accept(
  store: BotShareDeviceStore,
  { phone, devicePublicKey = signKey() }: { phone?: boolean; devicePublicKey?: string }
) {
  const delivery = ShareAcceptDelivery.parse({
    kind: 'share_accept',
    deliveryId: randomUUID(),
    expiresAt: 1,
    conversation: { source: 'orca', externalId: `share-${TEAMMATE.accountId}` },
    shareId: `share-${TEAMMATE.accountId}`,
    ...TEAMMATE,
    devicePublicKey,
    sealKey: boxKey(),
    ...(phone ? { phone: true } : {})
  })
  await acceptBotShare(
    {
      bots: { list: () => [{ id: TEAMMATE.botId, ...SHARED }] },
      // The pass is checked in phone-stays-connected.test.ts; here it always counts.
      mintOffer: ({ signedInPhone, ...ask }) =>
        mintBotShareOffer(
          {
            store,
            relay: {
              createPairingRelay: async (relayDeviceId) => ({
                relay: {
                  v: 1,
                  directorUrl: 'https://director.example',
                  cellUrl: 'https://cell.example',
                  assignmentEpoch: 1,
                  relayHostId: 'AbCdEf0123_-xyZ9',
                  inviteToken: 'invite'.padEnd(43, 'x'),
                  inviteExpiresAt: 2,
                  e2eeFraming: 2
                },
                binding: {
                  relayHostId: 'AbCdEf0123_-xyZ9',
                  relayDeviceId,
                  ownerIdentityKey: 'owner',
                  inviteExpiresAt: 2
                }
              })
            },
            hostPublicKeyB64: boxKey(),
            bindRelay: (deviceId, binding) => store.setRelayBinding(deviceId, binding),
            revokeRelay: vi.fn()
          },
          {
            ...ask,
            ...(signedInPhone
              ? {
                  accountPhone: {
                    accountId: ask.accountId,
                    sessionId: 'rtf_phone',
                    phoneKey: signedInPhone.phoneKey
                  }
                }
              : {})
          }
        ),
      revokeDevices: async () => true,
      putOffer: async () => ({ ok: true })
    },
    delivery
  )
  return store.list().find((row) => row.devicePublicKeyB64 === devicePublicKey)!
}

const Reply = z.looseObject({
  ok: z.boolean(),
  error: z.looseObject({ code: z.string() }).optional()
})

/** The host after a start: its devices as saved in `userDataPath`, and calls over a signed-in socket. */
function startHost(runtime: Awaited<ReturnType<typeof rig>>['runtime'], userDataPath: string) {
  const devices = runtime.botShareDevices
  const server = new OrcaRuntimeRpcServer({ runtime, userDataPath })
  server['loadPairingIdentity']()
  runtime.botShareDevices = devices
  const store = server.getBotShareDevices()!
  const connect = (deviceId: string, teammateView?: { accountId: string }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
    const socket = {
      connectionId: `socket-${randomUUID()}`,
      device: {
        ...botSharePrincipalOf(store.get(deviceId)!),
        ...(teammateView ? { teammateView } : {})
      },
      transcriptHashB64: null,
      clientCapabilities: EVERY_CLAIM,
      transport: { transport: 'direct' }
    } as unknown as AuthenticatedMobileSocket
    return async (method: string, params: unknown = {}) => {
      const replies: unknown[] = []
      await server['handleWebSocketMessage'](
        JSON.stringify({ id: randomUUID(), method, params }),
        (reply: string) => void replies.push(JSON.parse(reply)),
        () => true,
        undefined,
        undefined,
        null,
        socket
      )
      return Reply.parse(replies.at(-1))
    }
  }
  return { server, store, connect }
}

it('keeps the phone to the listed calls, whatever it claims, also after a reconnect and a restart', async () => {
  const { runtime, workspace } = await rig()
  const userDataPath = tempDir()
  const first = startHost(runtime, userDataPath)
  const phone = await accept(first.store, { phone: true })
  const computer = await accept(first.store, {})

  // The host started again, from what it saved.
  const { server, store, connect } = startHost(runtime, userDataPath)
  server['teammateDevices'].phones.extend({ sessionId: 'rtf_phone', until: Infinity })
  for (const call of [connect(phone.deviceId), connect(phone.deviceId)]) {
    const reached: string[] = []
    for (const { name } of ALL_RPC_METHODS) {
      if (!ALLOWED.includes(name) && (await call(name)).error?.code !== 'forbidden') {
        reached.push(name)
      }
    }
    expect(reached).toEqual([])
    expect(
      await call('rpc.callInParts', { method: 'session.tabs.list', params: {} })
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(await call('status.get')).toMatchObject({ ok: true, result: { deviceScope: 'mobile' } })
    expect(await call('bots.list')).toMatchObject({
      ok: true,
      result: { bots: [{ id: TEAMMATE.botId }] }
    })
  }
  // Naming someone's workspace on the handshake opens none of it.
  const viewing = connect(phone.deviceId, { accountId: OTHER.accountId })
  expect(await viewing('session.tabs.list', { worktree: `id:${workspace}` })).toMatchObject({
    ok: false
  })
  // Nor does a message held for it reach past the list.
  await expect(
    server['callAsBotShareDevice'](store.get(phone.deviceId)!, 'bots.update', {})
  ).rejects.toThrow(/not available/)

  // The same teammate's computer keeps its workspace access.
  expect(
    await connect(computer.deviceId)('session.tabs.list', { worktree: `id:${workspace}` })
  ).toMatchObject({ ok: true })
  // Every chat of the shared agent, the owner's too, as on that computer; no other agent's.
  const chat = connect(phone.deviceId)
  expect(await chat('agentSession.history', { sessionId: O, direction: 'tail' })).toMatchObject({
    ok: true
  })
  expect(
    await chat('agentSession.history', { sessionId: 'chat-elsewhere', direction: 'tail' })
  ).toMatchObject({ ok: false, error: { code: 'not_found' } })
})

it('allows exactly the listed calls; one added later is refused until it is listed', async () => {
  const phone = await accept(new BotShareDeviceStore(tempDir(), () => true), { phone: true })
  const scope = botShareCallerScopeOf(phone, EVERY_CLAIM)
  expect(
    ALL_RPC_METHODS.filter(
      ({ name, permission, share }) => !denyRpcMethodForCaller(scope, name, permission, share)
    )
      .map(({ name }) => name)
      .toSorted()
  ).toEqual(ALLOWED)
  expect(
    denyRpcMethodForCaller(scope, 'agentSession.addedLater', 'workspace', SHARE_SELF)
  ).not.toBeNull()
})

it('saves the phone in a form older builds refuse, and a computer as before', async () => {
  const dir = tempDir()
  const store = new BotShareDeviceStore(dir, () => true)
  const phone = await accept(store, { phone: true })
  const computer = await accept(store, {})
  const saved = JSON.parse(readFileSync(join(dir, 'bot-share-devices.json'), 'utf-8')).devices
  // Builds from before read only `runtime` and `mobile`: another scope is a row they refuse and keep.
  // As an extra field they would sign the phone in with a computer's rights.
  expect(saved[0]).toMatchObject({ deviceId: phone.deviceId, scope: 'signed-in-phone' })
  expect(Object.keys(saved[1]).toSorted()).toEqual([
    'accountId',
    'botId',
    'deviceId',
    'devicePublicKeyB64',
    'pairedAt',
    'relayBinding',
    'scope'
  ])
  expect(saved[1].scope).toBe('runtime')
  expect(new BotShareDeviceStore(dir, () => true).list()).toEqual([phone, computer])
})

it('never gives one device key two kinds of rights', async () => {
  const store = new BotShareDeviceStore(tempDir(), () => true)
  const [phoneKey, computerKey] = [signKey(), signKey()]
  const phone = await accept(store, { phone: true, devicePublicKey: phoneKey })
  await accept(store, { devicePublicKey: computerKey })
  await expect(accept(store, { devicePublicKey: phoneKey })).rejects.toThrow('device_key_in_use')
  await expect(accept(store, { phone: true, devicePublicKey: computerKey })).rejects.toThrow(
    'device_key_in_use'
  )
  // The phone asking again keeps its row.
  expect((await accept(store, { phone: true, devicePublicKey: phoneKey })).deviceId).toBe(
    phone.deviceId
  )
  expect(store.list()).toHaveLength(2)
})
