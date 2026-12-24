import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import nacl from 'tweetnacl'
import { WebSocketServer } from 'ws'
import { E2EEChannel } from './e2ee-channel'
import { BROWSER_EXPECT_URL_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { PAIRING_OFFER_VERSION } from '../../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_STAGED_CODE
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

type ReplyPhase = 'original' | 'read-refusal' | 'read-disconnect' | 'read-original'

export async function startPairedEvalReplyFixture(phase: ReplyPhase, code = 'method_not_found') {
  const keys = nacl.box.keyPair()
  const token = randomUUID()
  const runtimeId = 'synthetic-paired-eval-runtime'
  const methods: string[] = []
  const diagnostic = { code, message: 'Synthetic RPC refusal', data: { diagnostic: 'fixture' } }
  let staged = ''
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (socket) => {
    const channel = new E2EEChannel(socket, {
      serverSecretKey: keys.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === token
          ? {
              scope: 'runtime',
              deviceId: 'fixture-device',
              clientId: 'fixture-client',
              callerFingerprint: 'fixture-caller',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: () => {},
      onError: (closeCode, reason) => socket.close(closeCode, reason)
    })
    channel.onMessage((message, reply) => {
      const { id, method } = JSON.parse(message)
      methods.push(method)
      const meta = { id, _meta: { runtimeId } }
      const respond = (result: object) => reply(JSON.stringify({ ...meta, ...result }))
      if (method === 'status.get') {
        respond({
          ok: true,
          result: {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            capabilities: [BROWSER_EXPECT_URL_RUNTIME_CAPABILITY]
          }
        })
      } else if (method === RUNTIME_RPC_READ_STAGED_REPLY_METHOD) {
        if (phase === 'read-disconnect') {
          socket.terminate()
        } else if (phase === 'read-original') {
          respond({ ok: true, result: { text: staged } })
        } else {
          respond({ ok: false, error: diagnostic })
        }
      } else if (phase === 'original') {
        respond({ ok: false, error: diagnostic })
      } else {
        staged = JSON.stringify({
          ...meta,
          ok: false,
          error: {
            code: 'browser_expected_profile_mismatch',
            message: 'Profile differs',
            data: { mayHaveStarted: false, browserPageId: 'page-1' }
          }
        })
        respond({
          ok: false,
          error: {
            code: RUNTIME_RPC_REPLY_STAGED_CODE,
            message: 'The reply is staged',
            data: { replyId: 'fixture-reply', length: staged.length }
          }
        })
      }
    })
    socket.on('message', (message) => channel.handleRawMessage(message.toString()))
  })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Expected a loopback address for the paired eval fixture')
  }
  return {
    pairingCode: encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      scope: 'runtime',
      endpoint: `ws://127.0.0.1:${address.port}`,
      publicKeyB64: Buffer.from(keys.publicKey).toString('base64'),
      deviceToken: token
    }),
    methods,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of server.clients) {
          socket.terminate()
        }
        server.close(() => resolve())
      })
  }
}
