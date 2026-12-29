import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { SignJWT } from 'jose'
import { z } from 'zod'
import { audit, equal, fail, hash, refreshRejected, str, token } from './auth-primitives.js'
import { registerLoginRoutes } from './login-routes.js'
import { authRequestValidator, rateLimiter } from './request-guards.js'
import { openSessionDb, refreshSealer, stableCloudProfile } from './session-db.js'
import { loadSigningKeys } from './signing-keys.js'
import { allowedEmail, upstreamOidc, type UpstreamConfig } from './upstream-oidc.js'

const credentials = z.object({ refreshToken: str })
const accessTtl = 15 * 60_000
const refreshTtl = 30 * 86400_000

type Config = {
  issuer: string
  clientId: string
  secret: string
  email: string
  userId: string
  upstream?: UpstreamConfig
  dataDir: string
  signingKey?: string
  previousPublicKey?: string
  trustProxy?: boolean
}
type Session = {
  id: string
  profile: string
  expires: number
  revoked: number
  user_id: string | null
  email: string | null
  name: string | null
  email_verified: number | null
}

export async function createService(config: Config) {
  if (
    config.upstream &&
    !config.upstream.allowAny &&
    !(config.upstream.allowedEmails?.length || config.upstream.allowedDomains?.length)
  ) {
    throw new Error('Upstream requires an allowlist or explicit allowAny')
  }
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const { pem, privateKey, kid, keys } = await loadSigningKeys(
    config.dataDir,
    config.signingKey,
    config.previousPublicKey
  )
  const db = openSessionDb(config.dataDir)
  const upstream =
    config.upstream &&
    upstreamOidc(config.upstream, `${config.issuer}/v1/desktop/auth/upstream/callback`)
  const { seal, unseal } = refreshSealer(config.secret || pem)
  const { rate, prune } = rateLimiter(config.trustProxy)
  const purge = () => {
    const now = Date.now()
    db.prepare('DELETE FROM codes WHERE expires<?').run(now)
    db.prepare('DELETE FROM upstream_states WHERE expires<?').run(now)
    db.prepare('DELETE FROM access WHERE expires<?').run(now)
    db.prepare(
      'UPDATE refresh SET successor=NULL WHERE rotated_at<? AND successor IS NOT NULL'
    ).run(now - 60_000)
    db.prepare(
      'DELETE FROM refresh WHERE session IN (SELECT id FROM sessions WHERE expires<? OR revoked=1)'
    ).run(now)
    db.prepare(
      'DELETE FROM sessions WHERE (expires<? OR revoked=1) AND NOT EXISTS (SELECT 1 FROM access WHERE access.session=sessions.id)'
    ).run(now)
    prune(now)
  }
  const app = new Hono()
  app.use('*', async (c, next) => {
    await next()
    c.header(
      'Cache-Control',
      c.req.path === '/.well-known/jwks.json' && c.res.ok ? 'public, max-age=300' : 'no-store'
    )
  })
  app.use(
    '*',
    bodyLimit({
      maxSize: 8192,
      onError: () => Response.json({ error: 'request_too_large' }, { status: 413 })
    })
  )
  const getSession = (raw: string): Session | undefined =>
    db
      .prepare(
        'SELECT s.* FROM access a JOIN sessions s ON s.id=a.session WHERE a.hash=? AND a.expires>? AND s.expires>? AND s.revoked=0'
      )
      .get(hash(raw), Date.now(), Date.now()) as Session | undefined
  const bearer = (header?: string) => /^Bearer ([^\s]+)$/.exec(header ?? '')?.[1] ?? ''
  const cloud = (s: Session) => ({
    cloudProfileId: s.profile,
    userId: s.user_id ?? config.userId,
    email: s.email ?? config.email,
    ...(s.name ? { displayName: s.name } : {}),
    linkedAt: Date.now()
  })
  const info = (s: Session) => ({
    cloud: cloud(s),
    organizations: [],
    capabilities: { flags: { 'relay.use': true }, refreshedAt: Date.now() }
  })
  const issue = (s: Session) => {
    const accessToken = token(),
      refreshToken = token(),
      expiresAt = Date.now() + accessTtl
    db.prepare('INSERT INTO access VALUES (?,?,?)').run(hash(accessToken), s.id, expiresAt)
    db.prepare('INSERT INTO refresh (hash,session,used) VALUES (?,?,0)').run(
      hash(refreshToken),
      s.id
    )
    return { accessToken, refreshToken, expiresAt, ...info(s) }
  }
  const body = async (request: Request) => {
    try {
      return await request.json()
    } catch {
      return null
    }
  }
  const cleanup = setInterval(purge, 60_000)
  cleanup.unref()
  const validAuth = authRequestValidator(config.clientId)
  const identityAllowed = (s: Session) => {
    if (!config.upstream) {
      return true
    }
    const prefix = `${hash(config.upstream.issuer)}:`
    if (s.user_id?.startsWith(prefix)) {
      return Number(s.email_verified) === 1 && !!s.email && allowedEmail(config.upstream, s.email)
    }
    return !!(
      config.upstream.keepSecretLogin &&
      config.secret &&
      (!s.user_id || s.user_id === config.userId)
    )
  }
  app.get('/healthz', (c) => c.json({ ok: true }))
  app.get('/.well-known/jwks.json', (c) => c.json({ keys }))
  registerLoginRoutes(app, { config, db, upstream, validAuth, rate })
  app.post('/v1/desktop/auth/session', async (c) => {
    const raw = await body(c.req.raw)
    const code = z.object({ code: str }).safeParse(raw)
    const row = code.success
      ? (db.prepare('SELECT * FROM codes WHERE hash=?').get(hash(code.data.code)) as
          | {
              challenge: string
              nonce: string
              state: string
              redirect: string
              profile: string
              expires: number
              user_id: string | null
              email: string | null
              name: string | null
              email_verified: number | null
            }
          | undefined)
      : undefined
    if (code.success) {
      db.prepare('DELETE FROM codes WHERE hash=?').run(hash(code.data.code))
    }
    const input = z
      .object({
        code: str,
        codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
        nonce: str,
        state: str,
        redirectUri: str,
        localProfileId: str
      })
      .safeParse(raw)
    if (!input.success) {
      return fail('invalid_request')
    }
    const p = input.data
    if (
      !row ||
      row.expires < Date.now() ||
      !equal(row.challenge, hash(p.codeVerifier)) ||
      !equal(row.nonce, p.nonce) ||
      !equal(row.state, p.state) ||
      row.redirect !== p.redirectUri ||
      row.profile !== p.localProfileId
    ) {
      return fail('invalid_grant', 401)
    }
    const s = {
      id: randomUUID(),
      profile: '',
      expires: Date.now() + refreshTtl,
      revoked: 0,
      user_id: row.user_id,
      email: row.email,
      name: row.name,
      email_verified: row.email_verified === null ? null : Number(row.email_verified)
    }
    if (!identityAllowed(s)) {
      audit('session_identity_denied')
      return fail('invalid_grant', 401)
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      s.profile = stableCloudProfile(db, s.user_id ?? config.userId, p.localProfileId)
      db.prepare(
        'INSERT INTO sessions (id,profile,expires,revoked,user_id,email,name,email_verified) VALUES (?,?,?,0,?,?,?,?)'
      ).run(s.id, s.profile, s.expires, s.user_id, s.email, s.name, s.email_verified)
      const result = issue(s)
      db.exec('COMMIT')
      return c.json(result)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
  app.post('/v1/desktop/auth/refresh', async (c) => {
    const input = credentials.safeParse(await body(c.req.raw))
    if (!input.success) {
      return fail('invalid_request')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = db
        .prepare(
          'SELECT s.*, r.used, r.rotated_at, r.successor FROM refresh r JOIN sessions s ON s.id=r.session WHERE r.hash=?'
        )
        .get(hash(input.data.refreshToken)) as
        | (Session & { used: number; rotated_at: number | null; successor: string | null })
        | undefined
      if (!row || row.revoked || row.expires < Date.now()) {
        db.exec('COMMIT')
        return refreshRejected(row && !row.revoked ? 'expired' : 'revoked')
      }
      if (!identityAllowed(row)) {
        db.exec('COMMIT')
        audit('session_identity_denied')
        return refreshRejected('revoked')
      }
      if (row.used) {
        if (row.rotated_at !== null && row.rotated_at + 60_000 >= Date.now() && row.successor) {
          let next: string
          try {
            next = unseal(row.successor)
          } catch {
            db.exec('COMMIT')
            return refreshRejected('reused')
          }
          let successor = db
            .prepare('SELECT used, successor FROM refresh WHERE hash=? AND session=?')
            .get(hash(next), row.id) as { used: number; successor: string | null } | undefined
          while (successor?.used && successor.successor) {
            try {
              next = unseal(successor.successor)
            } catch {
              db.exec('COMMIT')
              return refreshRejected('reused')
            }
            successor = db
              .prepare('SELECT used, successor FROM refresh WHERE hash=? AND session=?')
              .get(hash(next), row.id) as typeof successor
          }
          if (successor && !successor.used) {
            const accessToken = token(),
              expiresAt = Date.now() + accessTtl
            db.prepare('INSERT INTO access VALUES (?,?,?)').run(
              hash(accessToken),
              row.id,
              expiresAt
            )
            db.exec('COMMIT')
            return c.json({ accessToken, refreshToken: next, expiresAt, ...info(row) })
          }
        }
        db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(row.id)
        db.exec('COMMIT')
        return refreshRejected('reused')
      }
      const result = issue(row)
      db.prepare('UPDATE refresh SET used=1, rotated_at=?, successor=? WHERE hash=?').run(
        Date.now(),
        seal(result.refreshToken),
        hash(input.data.refreshToken)
      )
      db.exec('COMMIT')
      return c.json(result)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
  app.post('/v1/desktop/auth/capabilities', (c) => {
    const s = getSession(bearer(c.req.header('authorization')))
    return s && identityAllowed(s) ? c.json(info(s)) : fail('unauthorized', 401)
  })
  app.post('/v1/desktop/auth/org', (c) =>
    getSession(bearer(c.req.header('authorization')))
      ? fail('organization_not_found', 403)
      : fail('unauthorized', 401)
  )
  app.post('/v1/desktop/auth/profile', async (c) => {
    const input = z
      .object({ refreshToken: str, orgId: str.optional(), name: str.optional() })
      .safeParse(await body(c.req.raw))
    db.exec('BEGIN IMMEDIATE')
    try {
      const s = getSession(bearer(c.req.header('authorization')))
      if (!s) {
        db.exec('COMMIT')
        return fail('unauthorized', 401)
      }
      if (!identityAllowed(s)) {
        db.exec('COMMIT')
        audit('session_identity_denied')
        return fail('invalid_grant', 401)
      }
      if (!input.success) {
        db.exec('COMMIT')
        return fail('invalid_request')
      }
      if (input.data.orgId) {
        db.exec('COMMIT')
        return fail('organization_not_found', 403)
      }
      const refresh = db
        .prepare('SELECT session FROM refresh WHERE hash=? AND used=0')
        .get(hash(input.data.refreshToken)) as { session: string } | undefined
      if (refresh?.session !== s.id) {
        db.exec('COMMIT')
        return fail('invalid_grant', 401)
      }
      const next = { ...s, id: randomUUID(), profile: randomUUID(), revoked: 0 }
      db.prepare(
        'INSERT INTO sessions (id,profile,expires,revoked,user_id,email,name,email_verified) VALUES (?,?,?,0,?,?,?,?)'
      ).run(
        next.id,
        next.profile,
        next.expires,
        next.user_id,
        next.email,
        next.name,
        next.email_verified
      )
      const result = issue(next)
      db.exec('COMMIT')
      return c.json(result)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
  app.post('/v1/desktop/auth/logout', async (c) => {
    const s = getSession(bearer(c.req.header('authorization'))),
      input = credentials.safeParse(await body(c.req.raw))
    if (!s) {
      return fail('unauthorized', 401)
    }
    if (!input.success) {
      return fail('invalid_request')
    }
    const r = db
      .prepare('SELECT session FROM refresh WHERE hash=?')
      .get(hash(input.data.refreshToken)) as { session: string } | undefined
    if (r?.session !== s.id) {
      return fail('invalid_grant', 401)
    }
    db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(s.id)
    return c.json({ ok: true })
  })
  app.post('/v1/desktop/auth/relay-token', async (c) => {
    const input = z
      .object({ relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/), hostPublicKeyB64: str })
      .safeParse(await body(c.req.raw))
    if (!input.success) {
      return fail('invalid_request')
    }
    const s = getSession(bearer(c.req.header('authorization')))
    if (!s || !identityAllowed(s)) {
      return fail('unauthorized', 401)
    }
    const raw = input.data.hostPublicKeyB64
    if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
      return fail('invalid_public_key')
    }
    const key = Buffer.from(raw, 'base64')
    if (key.length !== 32 || key.toString('base64') !== raw) {
      return fail('invalid_public_key')
    }
    const hostId = createHash('sha256').update(key).digest('base64url').slice(0, 16)
    if (!equal(hostId, input.data.relayHostId)) {
      return fail('host_id_mismatch')
    }
    const exp = Math.floor(Date.now() / 1000) + 300
    const relayToken = await new SignJWT({
      prof: s.profile,
      relayHostId: hostId,
      purpose: 'host-control'
    })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setSubject(s.user_id ?? config.userId)
      .setIssuer(config.issuer)
      .setAudience('orca-relay')
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(privateKey)
    const current = getSession(bearer(c.req.header('authorization')))
    if (!current || !identityAllowed(current)) {
      return fail('unauthorized', 401)
    }
    return c.json({ relayToken, expiresAt: exp * 1000 })
  })
  app.post('/v1/desktop/auth/connector-token', (c) =>
    getSession(bearer(c.req.header('authorization')))
      ? fail('connector_disabled', 501)
      : fail('unauthorized', 401)
  )
  return {
    app,
    close: () => {
      clearInterval(cleanup)
      db.close()
    }
  }
}
