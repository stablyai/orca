// An in-memory C1 connector (DESIGN 5.1) for desktop tests: answers the routes the cloud-bots client
// calls with the wire's example payloads, and enforces what the real one does at the edge: the
// bearer, `x-orca-org`, requestId idempotency and the approval binding.
import { createHash } from 'node:crypto'
import {
  APPROVAL,
  BOT,
  RUN,
  SHA_HEAD,
  approval as sampleApproval,
  bot as sampleBot
} from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { c1FakeRoutes } from './cloud-bots-c1-fake-routes.test-fixture'
import { isJson, type Json } from './cloud-bots-c1-fake-types.test-fixture'

export type CloudBotsC1Fake = {
  fetch: typeof globalThis.fetch
  /** Bearer tokens the fake accepts; drop one to make it answer 401. */
  tokens: Set<string>
  orgId: string
  /** Every request, as `METHOD /path`, in order. */
  calls: string[]
  bots: Map<string, Json>
}

export function createCloudBotsC1Fake(
  options: { tokens?: string[]; orgId?: string } = {}
): CloudBotsC1Fake {
  const tokens = new Set(options.tokens ?? ['bots-token-1'])
  const orgId = options.orgId ?? 'org_acme'
  const calls: string[] = []
  const bots = new Map<string, Json>([[BOT, { ...sampleBot }]])
  const requests = new Map<string, { hash: string; status: number; body: unknown }>()
  const approval: Json = structuredClone(sampleApproval)

  const answer = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  const error = (status: number, code: string, message: string): Response =>
    answer(status, { error: { code, message } })

  // A mutation answers once per requestId; the same id with another body is a conflict.
  const idempotent = (
    key: string,
    body: Json,
    run: () => { status: number; body: unknown }
  ): Response => {
    const requestId = String(body.requestId ?? '')
    const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const seen = requests.get(`${key} ${requestId}`)
    if (seen) {
      return seen.hash === hash
        ? answer(seen.status, seen.body)
        : error(409, 'request_id_conflict', 'That request id was used for another request.')
    }
    const result = run()
    if (result.status < 400) {
      requests.set(`${key} ${requestId}`, { hash, ...result })
    }
    return answer(result.status, result.body)
  }

  const routes = c1FakeRoutes({ answer, error, idempotent, bots, approval })

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push(`${method} ${url.pathname}`)
    const headers = new Headers(init?.headers)
    const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? ''
    if (!tokens.has(bearer)) {
      return error(401, 'unauthenticated', 'Sign in again.')
    }
    if (headers.get('x-orca-org') !== orgId) {
      return error(403, 'forbidden', 'Wrong team.')
    }
    const parsed: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    const body: Json = isJson(parsed) ? parsed : {}
    for (const [routeMethod, pattern, handler] of routes) {
      const match = routeMethod === method ? url.pathname.match(pattern) : null
      if (match) {
        return handler(match, body, url)
      }
    }
    return error(404, 'not_found', 'No such route.')
  }

  return { fetch, tokens, orgId, calls, bots }
}

export {
  SHA_HEAD as CLOUD_BOTS_FAKE_HEAD,
  APPROVAL as CLOUD_BOTS_FAKE_APPROVAL,
  RUN as CLOUD_BOTS_FAKE_RUN
}
