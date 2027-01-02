// Terminates every outgoing TLS connection locally. Nothing leaves the machine: known paths get invented answers, the rest 503.
import http from 'node:http'
import tls from 'node:tls'
import fs from 'node:fs'
import zlib from 'node:zlib'

const [, , port, mock, run] = process.argv
const log = (l) => fs.appendFileSync(run + '/sink.log', new Date().toISOString() + ' ' + l + '\n')
const ctx = tls.createSecureContext({
  key: fs.readFileSync(run + '/tmp/leaf.key'),
  cert: fs.readFileSync(run + '/tmp/leaf.crt')
})
const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const who = () => JSON.parse(fs.readFileSync(run + '/login.json'))
const codexTokens = () => {
  const w = who().codex
  const n = Math.floor(Date.now() / 1000)
  const j =
    b({ alg: 'none', typ: 'JWT' }) +
    '.' +
    b({
      email: w.email,
      email_verified: true,
      sub: w.sub,
      iat: n,
      exp: n + 864000,
      'https://api.openai.com/auth': {
        chatgpt_account_id: w.account,
        chatgpt_plan_type: 'plus',
        chatgpt_user_id: w.sub,
        user_id: w.sub
      }
    }) +
    '.x'
  return { id_token: j, access_token: j, refresh_token: 'fake-refresh-' + w.account }
}
const people = {
  a: ['ada@example.test', 'Demo'],
  b: ['bob.claude@example.test', 'Beta Studio'],
  c: ['carol.claude@example.test', 'Gamma Corp']
}
const claude = (auth) => {
  const tag = /oauth-([abc])$/.exec(auth ?? '')?.[1]
  const hex = tag && Buffer.from(`qa-${tag}`).toString('hex').padStart(12, '0')
  const w = tag
    ? {
        uuid: `00000000-0000-4000-8000-${hex}`,
        org: `00000000-0000-4000-9000-${hex}`,
        email: people[tag][0],
        orgName: people[tag][1]
      }
    : who().claude
  return {
    account: {
      uuid: w.uuid,
      email: w.email,
      email_address: w.email,
      full_name: 'Invented',
      display_name: 'Invented',
      has_claude_max: false,
      has_claude_pro: true
    },
    organization: {
      uuid: w.org,
      name: w.orgName,
      organization_type: 'claude_pro',
      rate_limit_tier: 'default_claude_pro',
      billing_type: 'stripe_subscription'
    }
  }
}
function forwardToMock(req, res, body, send) {
  const h = {}
  for (const k of ['authorization', 'chatgpt-account-id', 'content-type', 'user-agent']) {
    if (req.headers[k]) h[k] = req.headers[k]
  }
  if (body.length) h['content-length'] = String(body.length)
  const u = http.request(
    {
      host: '127.0.0.1',
      port: mock,
      path: req.url,
      method: req.method,
      headers: h
    },
    (x) => {
      res.writeHead(x.statusCode, x.headers)
      x.pipe(res)
    }
  )
  u.on('error', () => send(502, {}))
  u.end(body)
}
function handle(host, req, res, body) {
  const p = req.url.split('?')[0]
  const send = (c, o) => {
    res.writeHead(c, { 'content-type': 'application/json', connection: 'close' })
    res.end(typeof o === 'string' ? o : JSON.stringify(o))
  }
  if (
    (host === 'api.anthropic.com' && p === '/api/oauth/usage') ||
    (host === 'chatgpt.com' &&
      /^\/backend-api\/(wham\/usage|wham\/rate-limit-reset-credits(\/consume)?|accounts\/check)/.test(p))
  ) {
    log(`LOCAL ${req.method} ${host}${p}`)
    return forwardToMock(req, res, body, send)
  }
  if (host === 'api.anthropic.com' && /^\/v1\/messages/.test(p)) {
    log(`LOCAL ${req.method} ${host}${p}`)
    return forwardToMock(req, res, body, send)
  }
  if (host === 'us.i.posthog.com') {
    let t = body
    try {
      if (req.headers['content-encoding'] === 'gzip' || (body[0] === 0x1f && body[1] === 0x8b)) t = zlib.gunzipSync(body)
    } catch {}
    fs.appendFileSync(run + '/telemetry.jsonl', t.toString() + '\n')
    log('TELEMETRY kept here ' + p)
    return send(200, { status: 1 })
  }
  if (host === 'auth.openai.com' && p === '/oauth/token') {
    const ex = /token-exchange/.test(body.toString())
    log('INVENTED codex token ' + (ex ? 'exchange' : 'code'))
    return send(200, ex ? { access_token: 'sk-invented' } : codexTokens())
  }
  if (/^(platform\.claude\.com|console\.anthropic\.com|api\.anthropic\.com)$/.test(host) && /oauth\/token$/.test(p)) {
    log('INVENTED claude token')
    const w = claude()
    return send(200, {
      token_type: 'Bearer',
      access_token: 'sk-ant-oat01-qa-fake-oauth-' + who().claude.tag,
      refresh_token: 'sk-ant-ort01-invented',
      expires_in: 28800,
      scope: 'user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload',
      account: w.account,
      organization: w.organization
    })
  }
  if (host === 'api.anthropic.com' && p === '/api/oauth/profile') {
    log('INVENTED claude profile')
    return send(200, claude(req.headers.authorization))
  }
  if (host === 'api.anthropic.com' && p === '/api/oauth/claude_cli/roles') {
    log('INVENTED claude roles')
    const o = claude(req.headers.authorization).organization
    return send(200, {
      organization_uuid: o.uuid,
      organization_name: o.name,
      organization_role: 'admin',
      workspace_role: null
    })
  }
  log(`BLOCKED ${req.method} ${host}${p}`)
  send(503, { error: 'blocked' })
}
const mk = (host) =>
  http.createServer((q, s) => {
    const c = []
    q.on('data', (x) => c.push(x))
    q.on('end', () => handle(host, q, s, Buffer.concat(c)))
  })
const m = new Map()
const srv = http.createServer((q, s) => {
  log('BLOCKED plain ' + q.url.split('?')[0])
  s.writeHead(503).end()
})
srv.on('connect', (q, sock, head) => {
  const host = q.url.split(':')[0]
  sock.on('error', () => {})
  sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  if (head?.length) sock.unshift(head)
  const t = new tls.TLSSocket(sock, { isServer: true, secureContext: ctx })
  t.on('error', (e) => {
    log('TLS ' + host + ' ' + e.code)
    sock.destroy()
  })
  if (!m.has(host)) m.set(host, mk(host))
  m.get(host).emit('connection', t)
})
srv.listen(+port, '127.0.0.1', () => log('listening'))
