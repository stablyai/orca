// A real encrypted connection to this computer, signed in by a device's own key as a phone's is.
import { once } from 'node:events'
import nacl from 'tweetnacl'
import { WebSocket } from 'ws'
import * as z from 'zod'
import { encodeDeviceProofMessage } from '../../shared/remote-runtime/pairing/device-key-proof'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { SimulatedMobileE2EEV2Peer } from '../runtime/mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer'

const Verdict = lazyZodSchema(() => z.looseObject({ type: z.string() }))
const Reply = lazyZodSchema(() =>
  z.looseObject({
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.looseObject({ code: z.string() }).optional()
  })
)

export async function dialAsDevice(args: {
  endpoint: string
  hostKey: string
  deviceId: string
  key: nacl.SignKeyPair
  /** Lets sockets work until this holds, under a fake clock. */
  io: (until: () => boolean) => Promise<void>
}) {
  const { deviceId, io, key } = args
  const socket = new WebSocket(args.endpoint)
  const hostKey = Buffer.from(args.hostKey, 'base64')
  const peer = new SimulatedMobileE2EEV2Peer(nacl.box.keyPair(), hostKey, null)
  const frames: string[] = []
  let closed = false
  socket.on('message', (frame) => frames.push(String(frame)))
  socket.on('close', () => (closed = true))
  const next = async () => {
    await io(() => frames.length > 0 || closed)
    return frames.shift() ?? null
  }
  const send = (message: object) => socket.send(peer.sealText(JSON.stringify(message)))
  await once(socket, 'open')
  socket.send(JSON.stringify(peer.hello))
  peer.acceptReady(JSON.parse((await next())!))
  const { transcriptHashB64 } = peer
  const proof = encodeDeviceProofMessage('auth', Buffer.from(transcriptHashB64, 'base64'))
  const deviceProofB64 = Buffer.from(nacl.sign.detached(proof, key.secretKey)).toString('base64')
  send({ type: 'e2ee_auth', v: 2, transcriptHashB64, deviceId, deviceProofB64 })
  const verdict = Verdict.parse(JSON.parse(peer.openText((await next())!)!))
  const call = async (method: string, params: unknown = {}) => {
    send({ id: `call-${method}`, method, params })
    const answer = await next()
    const reply = answer ? Reply.parse(JSON.parse(peer.openText(answer)!)) : null
    return reply ? (reply.ok ? reply.result : reply.error?.code) : 'closed'
  }
  return {
    socket,
    signedIn: verdict.type === 'e2ee_authenticated',
    call,
    status: async () => (typeof (await call('status.get')) === 'object' ? 'ok' : 'refused'),
    renew: (phonePass: string) => call('pairing.renewPhonePass', { phonePass })
  }
}
