import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { isRpcNotSent } from '../rpc/rpc-not-sent'

type LinkOptions = {
  onHello?: (hello: unknown) => void
  onAuthenticated: () => void
  onText: (plaintext: string) => void
  onError: (error: Error) => void
}

// A scripted E2EE link: the test decides what each write returns and answers frames by hand.
const link = vi.hoisted(
  (): { options: unknown; written: string[]; send: (plaintext: string) => boolean } => ({
    options: null,
    written: [],
    send: () => true
  })
)

vi.mock('../encryption/mobile-relay-e2ee-link', () => ({
  MobileRelayE2eeLink: class {
    constructor(options: unknown) {
      link.options = options
    }
    sendText(plaintext: string): boolean {
      link.written.push(plaintext)
      return link.send(plaintext)
    }
    close(): void {}
  }
}))
vi.mock('../connection/mobile-runtime-capability-negotiation', () => ({
  settleMobileRuntimeCapabilities: async () => {}
}))
vi.mock(
  '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract')
    >()),
    PairingGetEndpointsResultSchema: { parse: (value: unknown) => value }
  })
)

const { connectMobileRelayRpcSession } = await import('./mobile-relay-rpc-session')

const RELAY = {
  v: 1,
  directorUrl: 'https://director.relay.invalid',
  cellUrl: 'https://cell.relay.invalid',
  assignmentEpoch: 1,
  relayHostId: 'host-1',
  e2eeFraming: 2
} as const

const options = (): LinkOptions => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked link stores exactly the options the session passed it.
  return link.options as LinkOptions
}

function lastRequestId(): string {
  const frame: unknown = JSON.parse(link.written.at(-1) ?? '{}')
  const id = Object(frame).id
  if (typeof id !== 'string') {
    throw new Error('no written request')
  }
  return id
}

async function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error
  )
}

async function connected() {
  link.written.length = 0
  link.send = () => true
  const session = connectMobileRelayRpcSession({
    relay: RELAY,
    resumeToken: 'resume',
    resumeCredentialVersion: 1,
    resumeConfirmReqId: 'confirm-1',
    deviceToken: 'device',
    desktopPublicKeyB64: 'key',
    requestTimeoutMs: 60_000
  })
  options().onHello?.({
    credentialKind: 'resume',
    acceptedCredentialVersion: 1,
    leaseExpiresAt: 1,
    resumeExpiresAt: 1
  })
  options().onAuthenticated()
  await Promise.resolve()
  options().onText(
    JSON.stringify({
      id: lastRequestId(),
      ok: true,
      result: { resumeConfirmation: { resumeExpiresAt: 1 }, relay: { relayHostId: 'host-1' } }
    })
  )
  for (let index = 0; index < 5 && session.getState() !== 'connected'; index += 1) {
    await Promise.resolve()
  }
  expect(session.getState()).toBe('connected')
  return session
}

afterEach(() => {
  link.send = () => true
})

describe('relay session producers', () => {
  it('P11: failWhenDisconnected before the session connects is not-sent', async () => {
    const session = connectMobileRelayRpcSession({
      relay: RELAY,
      resumeToken: 'resume',
      resumeCredentialVersion: 1,
      resumeConfirmReqId: 'confirm-1',
      deviceToken: 'device',
      desktopPublicKeyB64: 'key'
    })
    const error = await settle(
      session.sendRequest('status.get', undefined, { failWhenDisconnected: true })
    )
    expect(isRpcNotSent(error)).toBe(true)
    session.close()
  })

  it('P13: a session that closes between the connect wait and sendRpc refuses as not-sent', async () => {
    const session = await connected()
    const pending = settle(session.sendRequest('status.get'))
    session.close()
    const error = await pending
    expect(error).toMatchObject({ message: 'relay session not connected' })
    expect(isRpcNotSent(error)).toBe(true)
  })

  it('P14: a link that refuses the frame before enqueueing is not-sent', async () => {
    const session = await connected()
    link.send = () => false
    const error = await settle(session.sendRequest('status.get'))
    expect(error).toMatchObject({ message: 'relay E2EE channel not ready' })
    expect(isRpcNotSent(error)).toBe(true)
    session.close()
  })

  it('P15a: a link failure raised synchronously inside the write is delivery-unknown', async () => {
    const session = await connected()
    link.send = () => {
      options().onError(new Error('queued send threw'))
      return true
    }
    const error = await settle(session.sendRequest('status.get'))
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(false)
  })

  it('P15c: a written request whose link then fails is delivery-unknown', async () => {
    const session = await connected()
    const pending = settle(session.sendRequest('status.get'))
    for (let index = 0; index < 5 && link.written.length < 2; index += 1) {
      await Promise.resolve()
    }
    options().onError(new Error('relay link failed'))
    const error = await pending
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(false)
  })
})
