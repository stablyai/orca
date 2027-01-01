import { edgeReceiptSlot, edgeRolloutPoint } from '@orca-cloud/push-contract/edge-host-slot'
import {
  EdgeDeviceDeleteSchema,
  EdgeDeviceSchema,
  EdgeHostOfferSchema,
  EdgeReceiptQuerySchema
} from '@orca-cloud/push-contract/edge-link-messages'
import {
  deriveEdgeLinkKeys,
  readEdgeSessionToken,
  type EdgeLinkKeys
} from '@orca-cloud/push-contract/edge-session-token'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import { PushSendRequestSchema, pushReceiptHints } from '@orca-cloud/push-contract/send-messages'
import { PushHostFingerprintSchema } from '@orca-cloud/push-contract/wire-scalars'
import { z } from 'zod'
import type { Env } from './env'
import { askShard } from './ask-shard'
import { askGateway } from './gateway-link'
import { shardAt, shardCount, shardForHost, shardForSlot } from './shard-directory'

export { ProviderRelay } from './provider-request'
export { ProviderTokens } from './provider-tokens'
export { AlertShard } from './push-shard'

const MAX_INTERNAL_BODY_BYTES = 512 * 1024
const EdgeDevicePutSchema = z
  .object({ hostFingerprint: PushHostFingerprintSchema, device: EdgeDeviceSchema })
  .strict()

let linkKeys: { secret: string; keys: Promise<EdgeLinkKeys> } | null = null
function keysFor(env: Env): Promise<EdgeLinkKeys> {
  if (linkKeys?.secret !== env.EDGE_LINK_SECRET) {
    linkKeys = { secret: env.EDGE_LINK_SECRET, keys: deriveEdgeLinkKeys(env.EDGE_LINK_SECRET) }
  }
  return linkKeys!.keys
}

export function servesHost(
  env: Pick<Env, 'EDGE_HOSTS' | 'EDGE_PERCENT'>,
  hostFingerprint: string
): boolean {
  return (
    (env.EDGE_HOSTS ?? '').split(/[\s,]+/).includes(hostFingerprint) ||
    edgeRolloutPoint(hostFingerprint) < Number(env.EDGE_PERCENT)
  )
}

const refuse = (error: string, status: number, headers?: Record<string, string>): Response =>
  Response.json({ error }, { status, ...(headers && { headers }) })

// Null when the body is too large; undefined when it is not JSON.
async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes) {
      return null
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(await new Blob(chunks).text()) ?? undefined
  } catch {
    return undefined
  }
}

async function send(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const bearer = /^bearer +(\S+) *$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  const session = await readEdgeSessionToken((await keysFor(env)).session, bearer, Date.now())
  // 401 makes the desktop sign in again, and the gateway then keeps a host this edge does not serve.
  if (!session.ok) {
    return refuse(session.reason === 'session_expired' ? 'session_expired' : 'invalid_token', 401)
  }
  if (!servesHost(env, session.hostFingerprint)) {
    return refuse('session_expired', 401)
  }
  const json = await readJson(request, PUSH_LIMITS.maxHttpBodyBytes)
  if (json === null) {
    return refuse('request_too_large', 413)
  }
  const body = PushSendRequestSchema.safeParse(json)
  if (!body.success) {
    return refuse('invalid_request', 400)
  }
  const { registrationIds, notification } = body.data
  const hints = pushReceiptHints(
    request.headers.get('x-orca-push-receipts') ?? undefined,
    registrationIds.length
  )
  const host = session.hostFingerprint
  // Safe to repeat: a shard queues an alert it already has only once.
  const answer = await askShard(
    async () => await shardForHost(env, host).send({ host, registrationIds, notification, hints }),
    (error) =>
      console.warn(
        JSON.stringify({
          event: 'orca_push_edge_send_failed',
          error: error instanceof Error ? error.message.slice(0, 80) : 'unknown'
        })
      )
  )
  if (answer && 'results' in answer) {
    return Response.json(answer)
  }
  if (answer?.refused === 'limited') {
    return refuse('rate_limited', 429)
  }
  if (answer?.refused !== 'unknown') {
    // The shard is down or full. The host signs in again and sends this alert once more; the shard
    // cannot take the offer either, so the gateway keeps the host.
    ctx.waitUntil(askGateway(env, 'counters', { edge_refused: 1 }, 5000).catch(() => {}))
  }
  return refuse('session_expired', 401)
}

async function internal(request: Request, env: Env, path: string): Promise<Response> {
  const expected = new TextEncoder().encode(`Bearer ${(await keysFor(env)).internalBearer}`)
  const given = new TextEncoder().encode(request.headers.get('authorization') ?? '')
  if (given.byteLength !== expected.byteLength || !crypto.subtle.timingSafeEqual(given, expected)) {
    return refuse('not_found', 404)
  }
  if (path === '/internal/status') {
    const shards = await Promise.all(
      Array.from({ length: shardCount(env) }, (_, index) => shardAt(env, index).status())
    )
    return Response.json({ shards })
  }
  const json = await readJson(request, MAX_INTERNAL_BODY_BYTES)
  switch (path) {
    case '/internal/hosts/offer': {
      const offer = EdgeHostOfferSchema.parse(json)
      const accepted =
        servesHost(env, offer.hostFingerprint) &&
        (await shardForHost(env, offer.hostFingerprint).adoptHost(offer))
      return Response.json({ accepted })
    }
    case '/internal/devices/put': {
      const { hostFingerprint, device } = EdgeDevicePutSchema.parse(json)
      await shardForHost(env, hostFingerprint).putDevice(hostFingerprint, device)
      return Response.json({ ok: true })
    }
    case '/internal/devices/delete': {
      const { hostFingerprint, registrationId } = EdgeDeviceDeleteSchema.parse(json)
      await shardForHost(env, hostFingerprint).deleteDevice(hostFingerprint, registrationId)
      return Response.json({ ok: true })
    }
    case '/internal/receipts/covers': {
      const query = EdgeReceiptQuerySchema.parse(json)
      const slot = edgeReceiptSlot(query.receiptId)
      return Response.json({
        covered: slot !== null && (await shardForSlot(env, slot).covers(query))
      })
    }
    default:
      return refuse('not_found', 404)
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === '/health') {
      return Response.json({ ok: true })
    }
    if (request.method === 'POST' && pathname === '/v1/send') {
      return await send(request, env, ctx)
    }
    if (request.method === 'POST' && pathname.startsWith('/internal/')) {
      try {
        return await internal(request, env, pathname)
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'orca_push_edge_internal_failed',
            path: pathname,
            error: error instanceof Error ? error.name : 'unknown'
          })
        )
        return refuse('internal', 500)
      }
    }
    return refuse('not_found', 404)
  }
} satisfies ExportedHandler<Env>
