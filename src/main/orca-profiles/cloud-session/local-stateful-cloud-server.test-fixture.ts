import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'

type RefreshTokenRecord = {
  token: string
  familyId: string
  rotatedAt: number | null
  revokedAt: number | null
  expiresAt: number
  childToken: string | null
}

export type RefreshLogEntry = {
  presented: string
  status: number
  outcome: string
  issued?: string
}

export const SLEEP_FIXTURE_USER = {
  userId: 'user_sleep_fixture_01',
  cloudProfileId: 'cprof_sleep_fixture_01',
  email: 'sleep-fixture@example.test',
  displayName: 'Sleep Fixture',
  linkedAt: 1_700_000_000_000
}

const ROTATION_GRACE_MS = 300_000
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000

/** Local stateful auth + relay + connector server matching stablyai/orca-cloud refresh semantics. */
export class LocalStatefulCloudServer {
  private server: Server | null = null
  baseUrl = ''
  readonly toldComputerKeys: unknown[] = []
  nowMs = (): number => Date.now()
  accessTokenTtlMs = 3_600_000
  relayTokenTtlMs = 300_000
  strictPre1697Grace = false
  dropNextRefreshAfter200 = false
  familyEndedReason: string | null = null
  private generation = 1
  private readonly tokens = new Map<string, RefreshTokenRecord>()
  private readonly validAccessTokens = new Map<string, number>()
  private readonly validConnectorTokens = new Set<string>()
  readonly refreshLog: RefreshLogEntry[] = []
  capabilitiesRefreshCount = 0
  relayTokenCount = 0
  connectorTokenCount = 0
  connectorHelloCount = 0
  connectorPollCount = 0
  userActionCount = 0

  constructor() {
    const now = this.nowMs()
    this.tokens.set('rt_gen_1', {
      token: 'rt_gen_1',
      familyId: 'fam_sleep_01',
      rotatedAt: null,
      revokedAt: null,
      expiresAt: now + REFRESH_TTL_MS,
      childToken: null
    })
    this.validAccessTokens.set('at_gen_1', now - 1_000)
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()))
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('expected TCP server address')
    }
    this.baseUrl = `http://127.0.0.1:${addr.port}`
  }

  async stop(): Promise<void> {
    const srv = this.server
    this.server = null
    if (!srv) {
      return
    }
    srv.closeAllConnections?.()
    await new Promise<void>((r) => srv.close(() => r()))
  }

  authConfig(): OrcaCloudAuthConfig {
    const ep = (p: string) => `${this.baseUrl}${p}`
    return {
      apiBaseUrl: this.baseUrl,
      authorizeEndpoint: ep('/v1/desktop/auth/authorize'),
      sessionEndpoint: ep('/v1/desktop/auth/session'),
      refreshEndpoint: ep('/v1/desktop/auth/refresh'),
      capabilitiesEndpoint: ep('/v1/desktop/auth/capabilities'),
      profileEndpoint: ep('/v1/desktop/auth/profile'),
      orgEndpoint: ep('/v1/desktop/auth/org'),
      logoutEndpoint: ep('/v1/desktop/auth/logout'),
      relayTokenEndpoint: ep('/v1/desktop/auth/relay-token'),
      connectorTokenEndpoint: ep('/v1/desktop/auth/connector-token'),
      relayDirectorUrl: this.baseUrl,
      clientId: 'orca-desktop',
      scope: 'openid profile email offline_access'
    }
  }

  private readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolveBody) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
          resolveBody(
            parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              ? Object.fromEntries(Object.entries(parsed))
              : {}
          )
        } catch {
          resolveBody({})
        }
      })
    })
  }

  private json(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(payload))
  }

  private requireAccessToken(req: IncomingMessage): boolean {
    const auth = req.headers.authorization
    const exp = auth?.startsWith('Bearer ') ? this.validAccessTokens.get(auth.slice(7)) : undefined
    return exp !== undefined && exp > this.nowMs()
  }

  private requireConnectorToken(req: IncomingMessage): boolean {
    const auth = req.headers.authorization
    return Boolean(auth?.startsWith('Bearer ') && this.validConnectorTokens.has(auth.slice(7)))
  }

  private sessionPayload(refreshToken: string, now: number): Record<string, unknown> {
    const accessToken = `at_gen_${this.generation}_${now}`
    const expiresAt = now + this.accessTokenTtlMs
    this.validAccessTokens.set(accessToken, expiresAt)
    return {
      accessToken,
      refreshToken,
      expiresAt,
      cloud: SLEEP_FIXTURE_USER,
      organizations: [{ orgId: 'org_sleep_01', name: 'Sleep Test Org', role: 'member' }],
      capabilities: {
        flags: { 'relay.use': true, team_settings: true },
        teamPolicy: { orgIds: ['org_sleep_01'] },
        refreshedAt: now
      },
      wakeToken: { token: `wake_tok_${this.generation}`, expiresAt }
    }
  }

  private handleRefresh(presented: string, now: number, res: ServerResponse): void {
    const record = this.tokens.get(presented)
    if (!record || (record.rotatedAt === null && record.expiresAt <= now)) {
      this.refreshLog.push({ presented, status: 401, outcome: 'expired' })
      this.json(res, 401, { error: 'invalid_refresh_token', reason: 'expired' })
      return
    }
    if (record.revokedAt !== null || this.familyEndedReason !== null) {
      const reason = this.familyEndedReason ?? 'revoked'
      this.refreshLog.push({ presented, status: 401, outcome: `already-revoked:${reason}` })
      this.json(res, 401, { error: 'invalid_refresh_token', reason })
      return
    }
    if (record.rotatedAt === null) {
      record.rotatedAt = now
      this.generation++
      const nextToken = `rt_gen_${this.generation}`
      record.childToken = nextToken
      this.tokens.set(nextToken, {
        token: nextToken,
        familyId: record.familyId,
        rotatedAt: null,
        revokedAt: null,
        expiresAt: now + REFRESH_TTL_MS,
        childToken: null
      })
      const payload = this.sessionPayload(nextToken, now)
      if (this.dropNextRefreshAfter200) {
        this.dropNextRefreshAfter200 = false
        this.refreshLog.push({
          presented,
          status: 200,
          outcome: 'rotated-dropped-after-commit',
          issued: nextToken
        })
        res.socket?.destroy()
        return
      }
      this.refreshLog.push({ presented, status: 200, outcome: 'rotated', issued: nextToken })
      this.json(res, 200, payload)
      return
    }
    const child = record.childToken ? this.tokens.get(record.childToken) : undefined
    const ageMs = Math.max(0, now - record.rotatedAt)
    const soleLiveChild =
      child &&
      child.revokedAt === null &&
      child.rotatedAt === null &&
      child.expiresAt > now &&
      Array.from(this.tokens.values()).every(
        (t) =>
          t.token === child.token ||
          t.familyId !== record.familyId ||
          t.revokedAt !== null ||
          t.rotatedAt !== null
      )
    if (!soleLiveChild || (this.strictPre1697Grace && ageMs >= ROTATION_GRACE_MS)) {
      this.familyEndedReason = 'reused'
      for (const rec of this.tokens.values()) {
        rec.revokedAt ??= now
      }
      this.refreshLog.push({ presented, status: 401, outcome: 'reuse-detected' })
      this.json(res, 401, { error: 'invalid_refresh_token', reason: 'reused' })
      return
    }
    const outcome = ageMs < ROTATION_GRACE_MS ? 'grace-replay' : 'reissued-unused-child'
    this.refreshLog.push({ presented, status: 200, outcome, issued: child.token })
    this.json(res, 200, this.sessionPayload(child.token, now))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', this.baseUrl).pathname
    const body = await this.readBody(req)
    const now = this.nowMs()
    if (path === '/v1/desktop/auth/refresh') {
      this.toldComputerKeys.push(body.computerKey)
      this.handleRefresh(typeof body.refreshToken === 'string' ? body.refreshToken : '', now, res)
      return
    }
    if (path === '/v1/assign') {
      this.json(res, 200, { v: 1, cellUrl: this.baseUrl, assignmentEpoch: 1, lease: 'lease_01' })
      return
    }
    if (
      path === '/v1/desktop/auth/capabilities' ||
      path === '/v1/desktop/auth/relay-token' ||
      path === '/v1/desktop/auth/connector-token'
    ) {
      if (!this.requireAccessToken(req)) {
        this.json(res, 401, { error: 'invalid_token' })
        return
      }
      if (path === '/v1/desktop/auth/capabilities') {
        this.capabilitiesRefreshCount++
        this.json(res, 200, {
          cloud: SLEEP_FIXTURE_USER,
          organizations: [{ orgId: 'org_sleep_01', name: 'Sleep Test Org', role: 'member' }],
          capabilities: {
            flags: { 'relay.use': true, team_settings: true },
            teamPolicy: { orgIds: ['org_sleep_01'] },
            refreshedAt: now
          }
        })
      } else if (path === '/v1/desktop/auth/relay-token') {
        this.relayTokenCount++
        this.json(res, 200, {
          relayToken: `relay_jwt_${this.relayTokenCount}`,
          expiresAt: now + this.relayTokenTtlMs
        })
      } else {
        this.connectorTokenCount++
        const connectorToken = `conn_tok_${this.connectorTokenCount}`
        this.validConnectorTokens.add(connectorToken)
        this.json(res, 200, {
          connectorToken,
          expiresAt: now + 300_000,
          wakeToken: { token: `conn_wake_${this.connectorTokenCount}`, expiresAt: now + 300_000 }
        })
      }
      return
    }
    if (
      path === CONNECTOR_PATHS.hello ||
      path === CONNECTOR_PATHS.poll ||
      path === '/v1/user-action'
    ) {
      if (!this.requireConnectorToken(req)) {
        this.json(res, 401, { error: 'invalid_token' })
        return
      }
      if (path === CONNECTOR_PATHS.hello) {
        this.connectorHelloCount++
        this.json(res, 200, { v: 1, helloRev: this.connectorHelloCount, features: ['answer'] })
      } else if (path === CONNECTOR_PATHS.poll) {
        this.connectorPollCount++
        this.json(res, 200, { v: 1, serverNow: now, deliveries: [], unsettled: [] })
      } else {
        this.userActionCount++
        this.json(res, 200, { ok: true })
      }
      return
    }
    this.json(res, 404, { error: 'not_found' })
  }
}
