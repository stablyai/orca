import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import { audit, equal, fail, hash, token } from './auth-primitives.js'
import type { AuthRequest, RateLimit } from './request-guards.js'
import type { UpstreamConfig, upstreamOidc } from './upstream-oidc.js'

type Identity = { userId: string; email: string; name: string }

type LoginRoutes = {
  config: {
    secret: string
    email: string
    userId: string
    upstream?: UpstreamConfig
  }
  db: DatabaseSync
  upstream: ReturnType<typeof upstreamOidc> | undefined
  validAuth: (params: Record<string, string>) => AuthRequest | null
  rate: RateLimit
}

/** Sign-in: the admin-secret form and the upstream OIDC round trip, each ending in a one-time code. */
export function registerLoginRoutes(
  app: Hono,
  { config, db, upstream, validAuth, rate }: LoginRoutes
) {
  const completeLogin = (params: AuthRequest, identity: Identity) => {
    const code = token()
    db.prepare(
      'INSERT INTO codes (hash,challenge,nonce,state,redirect,profile,expires,user_id,email,name,email_verified) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      hash(code),
      params.code_challenge,
      params.nonce,
      params.state,
      params.redirect_uri,
      params.local_profile_id,
      Date.now() + 300_000,
      identity.userId,
      identity.email,
      identity.name,
      identity.userId.startsWith(`${hash(config.upstream?.issuer ?? '')}:`) ? 1 : 0
    )
    const redirect = new URL(params.redirect_uri)
    redirect.searchParams.set('code', code)
    redirect.searchParams.set('state', params.state)
    return redirect.toString()
  }
  app.get('/v1/desktop/auth/authorize', async (c) => {
    const params = validAuth(c.req.query())
    if (!params) {
      return fail('invalid_request')
    }
    if (
      upstream &&
      !(config.upstream?.keepSecretLogin && config.secret && c.req.query('secret_login') === 'true')
    ) {
      const limiter = rate(c, 'authorize', Infinity, 30)
      if (limiter.limited) {
        audit('authorize_rate_limited')
        return fail('rate_limited', 429)
      }
      limiter.failure()
      db.prepare('DELETE FROM upstream_states WHERE expires<=?').run(Date.now())
      const pending = db.prepare('SELECT COUNT(*) AS count FROM upstream_states').get() as {
        count: number
      }
      if (pending.count >= 10000) {
        audit('authorize_capacity')
        return fail('upstream_busy', 503)
      }
      const state = token(),
        verifier = token(),
        nonce = token()
      try {
        const url = await upstream.authorize(state, nonce, hash(verifier))
        const current = db.prepare('SELECT COUNT(*) AS count FROM upstream_states').get() as {
          count: number
        }
        if (current.count >= 10000) {
          audit('authorize_capacity')
          return fail('upstream_busy', 503)
        }
        db.prepare('INSERT INTO upstream_states VALUES (?,?,?,?,?)').run(
          hash(state),
          JSON.stringify(params),
          verifier,
          nonce,
          Date.now() + 300_000
        )
        c.header('Referrer-Policy', 'no-referrer')
        return c.redirect(url, 303)
      } catch {
        audit('upstream_unavailable')
        return fail('upstream_unavailable', 401)
      }
    }
    c.header('Cache-Control', 'no-store')
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; form-action 'self' http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'"
    )
    return c.html(
      '<!doctype html><title>Orca sign in</title><h1>Orca sign in</h1><form method="post"><label>Admin secret <input type="password" name="secret" required autofocus></label><button>Sign in</button></form>'
    )
  })
  app.post('/v1/desktop/auth/authorize', async (c) => {
    const params = validAuth(c.req.query())
    if (!params) {
      return fail('invalid_request')
    }
    if (upstream && (!config.upstream?.keepSecretLogin || !config.secret)) {
      return fail('invalid_credentials', 401)
    }
    const limiter = rate(c)
    if (limiter.limited) {
      return fail('rate_limited', 429)
    }
    let form: Record<string, unknown>
    try {
      form = await c.req.parseBody()
    } catch {
      return fail('invalid_request')
    }
    if (typeof form.secret !== 'string' || !equal(form.secret, config.secret)) {
      limiter.failure()
      audit('secret_invalid')
      return fail('invalid_credentials', 401)
    }
    audit('secret_login_success')
    c.header('Referrer-Policy', 'no-referrer')
    return c.redirect(
      completeLogin(params, { userId: config.userId, email: config.email, name: '' }),
      303
    )
  })
  app.get('/v1/desktop/auth/upstream/callback', async (c) => {
    const limiter = rate(c, 'callback', Infinity)
    if (limiter.limited) {
      audit('callback_rate_limited')
      return fail('rate_limited', 429)
    }
    const state = c.req.query('state'),
      code = c.req.query('code')
    const row =
      state && state.length <= 2048
        ? (db.prepare('DELETE FROM upstream_states WHERE hash=? RETURNING *').get(hash(state)) as
            | { params: string; verifier: string; nonce: string; expires: number }
            | undefined)
        : undefined
    if (!upstream || !row || row.expires <= Date.now()) {
      limiter.failure()
      audit('callback_invalid_state')
      return fail('invalid_grant', 401)
    }
    let params: AuthRequest
    try {
      const parsed = validAuth(JSON.parse(row.params) as Record<string, string>)
      if (!parsed) {
        throw new Error('invalid stored auth request')
      }
      params = parsed
    } catch {
      limiter.failure()
      audit('callback_invalid_state')
      return fail('invalid_grant', 401)
    }
    const reject = (reason: string, cancelled = false) => {
      if (!cancelled) {
        limiter.failure()
      }
      audit(reason)
      const redirect = new URL(params.redirect_uri)
      redirect.searchParams.set('error', cancelled ? 'access_denied' : 'invalid_grant')
      redirect.searchParams.set('state', params.state)
      c.header('Referrer-Policy', 'no-referrer')
      return c.redirect(redirect.toString(), 303)
    }
    if (c.req.query('error')) {
      return reject('upstream_authorization_error', c.req.query('error') === 'access_denied')
    }
    if (!code || code.length > 2048) {
      return reject('callback_invalid_code')
    }
    try {
      const identity = await upstream.exchange(code, row.verifier, row.nonce)
      audit('upstream_login_success')
      c.header('Referrer-Policy', 'no-referrer')
      return c.redirect(completeLogin(params, identity), 303)
    } catch (error) {
      const known = [
        'invalid_identity',
        'invalid_authorized_party',
        'invalid_userinfo',
        'email_unverified',
        'email_not_allowed'
      ]
      return reject(
        error instanceof Error && known.includes(error.message)
          ? error.message
          : 'upstream_validation_failed'
      )
    }
  })
}
