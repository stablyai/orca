import { sealComputerCode } from '#shared/bots/sharing/bot-team-share-seal'
import { MOBILE_PAIRED_E2EE_PRIMITIVES as primitives } from '../transport/encryption/mobile-paired-e2ee-primitives'
import { pairingRelay } from './pairing-relay-fixture'

// A small Orca Cloud with one account and two computers.

const keyOf = (seed: number) => primitives.encodeBase64(new Uint8Array(32).fill(seed))
export const listed = (name: string, seed: number) => ({
  computerId: `computer-${seed}`,
  name,
  platform: 'darwin',
  publicKey: keyOf(seed),
  online: true,
  lastActiveAt: 1
})
export const STUDIO = listed('Studio Mac', 1)
export const OFFICE = listed('Office Mac mini', 2)
export const BOTH = [STUDIO.publicKey, OFFICE.publicKey]
export const listOf =
  (...computers: object[]) =>
  () =>
    Response.json({ v: 1, serverNow: 1, computers })
export const keysOf = (...keys: string[]) => ({ keys, olderComputers: false, check: 'on' })

export const cloud = {
  signInEnded: false,
  issued: 0,
  asks: new Array<{
    requestId: string
    computerId: string
    sealKey: string
    phonePass?: string
  }>(),
  list: (): Response => Response.json({}),
  keysAsked: 0,
  keys: (): Response | Promise<Response> => Response.json({}),
  answer: (_ask: {
    requestId: string
    computerId: string
    sealKey: string
  }): object | Promise<object> => ({})
}

export const offerOf = (publicKeyB64: string) => ({
  v: 2 as const,
  endpoint: 'ws://127.0.0.1:1',
  deviceToken: 'device-token',
  publicKeyB64,
  relay: pairingRelay()
})

export const codeFor = (publicKeyB64: string) => (ask: { requestId: string; sealKey: string }) => {
  const code = {
    v: 1 as const,
    requestId: ask.requestId,
    pairingUrl: `orca://pair?code=${btoa(JSON.stringify(offerOf(publicKeyB64)))}`
  }
  return {
    v: 1,
    state: 'opened',
    sealedCode: sealComputerCode(primitives, { sealKey: ask.sealKey, code })
  }
}

export async function answer(url: string, init?: RequestInit): Promise<Response> {
  const path = new URL(url).pathname
  const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
  if (path === '/v1/desktop/auth/clients/orca-mobile') {
    return Response.json({ clientId: 'orca-mobile' })
  }
  if (path === '/v1/desktop/auth/logout') {
    return Response.json({ ok: true })
  }
  if (path.startsWith('/v1/desktop/auth/')) {
    if (cloud.signInEnded) {
      return Response.json({ error: 'invalid_refresh_token' }, { status: 401 })
    }
    cloud.issued += 1
    return Response.json({
      accessToken: `access-${cloud.issued}`,
      refreshToken: `refresh-${cloud.issued}`,
      expiresAt: Date.now() + 60 * 60_000,
      cloud: { userId: 'usr_alex', email: 'alex@example.com' },
      phonePass: { token: `pass-${cloud.issued}`, expiresAt: Date.now() + 135 * 60_000 }
    })
  }
  if (path === '/v1/desktop/computer-keys') {
    cloud.keysAsked += 1
    return cloud.keys()
  }
  if (path === '/v1/computers') {
    return cloud.list()
  }
  if (path.endsWith('/open')) {
    const requestId = `request-${cloud.asks.length + 1}`
    const computerId = path.split('/').at(-2) ?? ''
    cloud.asks.push({ requestId, computerId, sealKey: body.sealKey, phonePass: body.phonePass })
    return Response.json({ requestId, serverNow: 1 }, { status: 202 })
  }
  const reply = await cloud.answer(cloud.asks.at(-1)!)
  return reply instanceof Response ? reply : Response.json(reply)
}
