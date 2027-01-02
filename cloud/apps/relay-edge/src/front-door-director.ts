// Director calls through a front door (dark). Clients that cannot reach the director's hostname
// (mainland China) retry POST /v1/resolve and POST /v1/assign at the front door they were last
// handed. Only a trusted ingress hop's requests are answered (ingress.ts). The answer comes from
// the host's own object, read-only, and only for a host the director placed here and is not taking
// away (no drain or export since its last assignment; host-relay/front-door-hold.ts): the director still
// places, moves and re-epochs every host, and old clients never send these requests.
// Residual window: a move away whose export lands but whose push elsewhere is lost leaves the hold
// set (the front door answers nothing until the director assigns the host again), never a stale yes.
//   FRONT_DOOR_DIRECTOR  optional, comma-separated: 'resolve', 'assign', and 'auth-origin'. With
//                        'auth-origin', an assign answer carries authOrigin = the front door when
//                        the ask carries front-door-auth-v1. Set it only where the front door also
//                        serves the token endpoints. Unset: these paths answer as before (404).
// A malformed value turns every feature off and reports why. It never throws.
import { ResolveRequestSchema } from '../../../packages/relay-contract/src/director-messages'
import { RELAY_PROTOCOL_LIMITS } from '../../../packages/relay-contract/src/protocol-limits'
import { ASSIGNMENT_LIMITS } from '../../../packages/relay-contract/src/assignment-invariants'
import { hashCredential } from '../../relay/src/credentials/credential-store'
import type { VerifyBody } from './admin'
import {
  ASSIGN_BODY_MAX,
  AssignBodySchema,
  RESOLVE_LIMITED_RETRY_AFTER_S,
  RETRY_AFTER_S,
  TOO_LARGE,
  fail,
  opaqueLease,
  readJson
} from './director'
import type { DirectorVerifyAnswer } from './host-relay/director-placement'
import { readBearer, type RelayJwtResult } from './jwt'
import { metric } from './metrics'
import type { Env } from './env'

const FEATURES = ['resolve', 'assign', 'auth-origin'] as const
export type FrontDoorFeature = (typeof FEATURES)[number]
// Mirrors the desktop's assign capability header (relay-http-client.ts).
const FRONT_DOOR_AUTH_CAPABILITY = 'front-door-auth-v1'
const configs = new WeakMap<object, ReadonlySet<FrontDoorFeature>>()

export function parseFrontDoorDirector(value: string | undefined): {
  features: ReadonlySet<FrontDoorFeature>
  problems: string[]
} {
  const tokens = (value ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
  const unknown = tokens.some((t) => !(FEATURES as readonly string[]).includes(t))
  if (unknown) {
    return { features: new Set(), problems: ['feature_unknown'] }
  }
  return { features: new Set(tokens as FrontDoorFeature[]), problems: [] }
}

// Validated once per isolate, like edgeConfig.
export function frontDoorDirectorFeatures(env: Env): ReadonlySet<FrontDoorFeature> {
  const cached = configs.get(env)
  if (cached) {
    return cached
  }
  const { features, problems } = parseFrontDoorDirector(env.FRONT_DOOR_DIRECTOR)
  configs.set(env, features)
  if (problems.length > 0) {
    console.error(
      JSON.stringify({ event: 'relay_edge_front_door_director_config_invalid', problems })
    )
    for (const problem of problems) {
      metric(env, 'front_door_director', 1, `config:${problem}`)
    }
  }
  return features
}

export type FrontDoorConfirm =
  | { outcome: 'confirmed'; assignmentEpoch: number }
  | { outcome: 'not_here' | 'held' }
export type FrontDoorVerifyAnswer = DirectorVerifyAnswer | { outcome: 'held' }

export type FrontDoorHost = {
  frontDoorVerify(body: VerifyBody, fallbackCellUrl: string): Promise<FrontDoorVerifyAnswer>
  frontDoorConfirm(ask: { userId: string; relayHostId: string }): Promise<FrontDoorConfirm>
}

export type FrontDoorDirectorContext = {
  features: ReadonlySet<FrontDoorFeature>
  // The front door's public origin the client dialled (the trusted ingress hop's): every answer
  // names it, since the client just reached the edge through it.
  origin: string
  host(relayHostId: string): FrontDoorHost
  verifyToken(token: string): Promise<RelayJwtResult>
  admit(kind: 'resolve'): Promise<boolean>
  record(label: string): void
  now(): number
}

// The route this module answers for, or null (the request routes as before).
export function frontDoorDirectorRoute(
  features: ReadonlySet<FrontDoorFeature>,
  method: string,
  path: string
): 'resolve' | 'assign' | null {
  if (method !== 'POST') {
    return null
  }
  if (path === '/v1/resolve' && features.has('resolve')) {
    return 'resolve'
  }
  if (path === '/v1/assign' && features.has('assign')) {
    return 'assign'
  }
  return null
}

// Refusals for a host the director is taking away: answered as any host not held here (404), but
// recorded as '<route>:held', so a hold that never clears shows in the metric.
const heldResponses = new WeakSet<Response>()

function held(): Response {
  const response = fail(404, 'not_here')
  heldResponses.add(response)
  return response
}

export async function handleFrontDoorDirector(
  request: Request,
  route: 'resolve' | 'assign',
  ctx: FrontDoorDirectorContext
): Promise<Response> {
  const response = route === 'resolve' ? await resolve(request, ctx) : await assign(request, ctx)
  ctx.record(`${route}:${heldResponses.has(response) ? 'held' : response.status}`)
  return response
}

async function resolve(request: Request, ctx: FrontDoorDirectorContext): Promise<Response> {
  if (!(await ctx.admit('resolve'))) {
    return fail(429, 'rate_limited', RESOLVE_LIMITED_RETRY_AFTER_S)
  }
  const raw = await readJson(request, RELAY_PROTOCOL_LIMITS.maxHttpBodyBytes)
  if (raw === TOO_LARGE) {
    return fail(413, 'request_too_large')
  }
  const body = ResolveRequestSchema.safeParse(raw)
  if (!body.success) {
    return fail(400, 'invalid_request')
  }
  const { relayHostId, resumeToken } = body.data
  let answer: FrontDoorVerifyAnswer
  try {
    answer = await ctx
      .host(relayHostId)
      .frontDoorVerify(
        { relayHostId, kind: 'resume', tokenHash: hashCredential(resumeToken) },
        ctx.origin
      )
  } catch {
    return fail(503, 'assignment_temporarily_unavailable', RETRY_AFTER_S)
  }
  // Not this edge's host: not this endpoint's to judge, so never a credential verdict.
  if (answer.outcome === 'held') {
    return held()
  }
  if (answer.outcome === 'not_here') {
    return fail(404, 'not_here')
  }
  if (answer.outcome !== 'verified') {
    return fail(401, 'invalid_credential')
  }
  return Response.json({
    v: 1,
    cellUrl: ctx.origin,
    assignmentEpoch: answer.assignmentEpoch,
    leaseExpiresAt: ctx.now() + ASSIGNMENT_LIMITS.activityLeaseMs
  })
}

async function assign(request: Request, ctx: FrontDoorDirectorContext): Promise<Response> {
  const token = readBearer(request.headers.get('authorization'))
  if (!token) {
    return fail(401, 'invalid_token')
  }
  const verified = await ctx.verifyToken(token)
  if (!verified.ok) {
    return verified.reason === 'keys_unavailable'
      ? fail(503, 'keys_unavailable', RETRY_AFTER_S)
      : fail(401, 'invalid_token')
  }
  const raw = await readJson(request, ASSIGN_BODY_MAX)
  if (raw === TOO_LARGE) {
    return fail(413, 'request_too_large')
  }
  const body = AssignBodySchema.safeParse(raw)
  if (!body.success) {
    return fail(400, 'invalid_request')
  }
  const { claims } = verified
  if (body.data.relayHostId !== claims.relayHostId) {
    return fail(403, 'host_identity_mismatch')
  }
  let answer: FrontDoorConfirm
  try {
    answer = await ctx
      .host(claims.relayHostId)
      .frontDoorConfirm({ userId: claims.userId, relayHostId: claims.relayHostId })
  } catch {
    return fail(503, 'assignment_temporarily_unavailable', RETRY_AFTER_S)
  }
  // Anything but the host's current placement here, for this account, is the director's to answer.
  if (answer.outcome === 'held') {
    return held()
  }
  if (answer.outcome !== 'confirmed') {
    return fail(404, 'not_here')
  }
  const capabilities = (request.headers.get('x-orca-host-capabilities') ?? '')
    .split(',')
    .map((c) => c.trim())
  const authOrigin =
    ctx.features.has('auth-origin') && capabilities.includes(FRONT_DOOR_AUTH_CAPABILITY)
      ? { authOrigin: ctx.origin }
      : {}
  return Response.json({
    v: 1,
    cellUrl: ctx.origin,
    assignmentEpoch: answer.assignmentEpoch,
    lease: opaqueLease(),
    ...authOrigin
  })
}
