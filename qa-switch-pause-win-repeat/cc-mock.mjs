// Local model and usage server for invented accounts A and B.
// Usage: node cc-mock.mjs <port> <run folder>
import http from 'node:http'
import zlib from 'node:zlib'
import fs from 'node:fs'

const [, , port, run] = process.argv
const J = JSON.stringify
const log = (e) => fs.appendFileSync(run + '/server.jsonl', J({ at: Date.now(), ...e }) + '\n')
const ctl = () => {
  for (let i = 0; i < 5; i++) {
    try {
      return JSON.parse(fs.readFileSync(run + '/control.json', 'utf8'))
    } catch {}
  }
  return {}
}
const saveCtl = (f) => {
  const F = run + '/control.json'
  const c = ctl()
  f(c)
  fs.writeFileSync(F + '.m', J(c))
  fs.renameSync(F + '.m', F)
  return c
}
const sec = () => Math.floor(Date.now() / 1000)
const texts = (c) =>
  typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((x) => typeof x?.text === 'string').map((x) => x.text) : []
const wrap =
  /^\s*<(environment_context|permissions|system-reminder|INSTRUCTIONS|turn_aborted|command_sessions|user_instructions|skills|apps|plugins|collaboration_mode|model_switch)|^# AGENTS\.md/i
const users = (b, codex) =>
  ((codex ? b.input : b.messages) || [])
    .filter((m) => m.role === 'user')
    .map((m) => texts(m.content).filter((t) => !wrap.test(t)).join('\n').trim())
    .filter(Boolean)
const tagOf = (b) => {
  const m = [...J(b.input || b.messages || '').matchAll(/\[k:([a-z0-9_-]+)\]/g)]
  return m.length ? m[m.length - 1][1] : null
}
const sse = (res, ev, h = {}) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...h })
  res.end(ev.map(([e, d]) => `event: ${e}\ndata: ${J({ type: e, ...d })}\n\n`).join(''))
}
const jwtSub = (auth) => {
  const m = /Bearer\s+[^.]+\.([^.]+)\./.exec(auth || '')
  if (!m) return ''
  try {
    return Buffer.from(m[1], 'base64url').toString('utf8')
  } catch {
    return ''
  }
}
const acct = (h) => {
  const s = [h['x-qa-codex-home'], h['chatgpt-account-id'], h.authorization, jwtSub(h.authorization), h['x-api-key']]
    .filter(Boolean)
    .join(' ')
  if (/fake-acct-a|acct_fake_a|oauth-a\b/.test(s)) return 'a'
  if (/fake-acct-b|acct_fake_b|oauth-b\b/.test(s)) return 'b'
  if (/cli|system|\.codex/.test(s)) return 'login'
  return '?'
}
const usageFor = (k, prov, a) => {
  const p = k.usage?.[prov] || {}
  return p[a] ?? p.a ?? p
}
const chatCfg = (k, tag, a) => {
  const c = k.chats?.[tag] ?? k.chats?.default ?? {}
  return c.byAccount?.[a] ?? c
}

http
  .createServer((q, res) => {
    const c = []
    q.on('data', (d) => c.push(d))
    q.on('end', async () => {
      let raw = Buffer.concat(c)
      if (q.headers['content-encoding'] === 'zstd') raw = zlib.zstdDecompressSync(raw)
      const p = q.url.split('?')[0]
      let b = {}
      try {
        b = JSON.parse(raw)
      } catch {}
      const js = (s, o, h = {}) => {
        res.writeHead(s, { 'content-type': 'application/json', ...h })
        res.end(J(o))
      }
      const a = acct(q.headers)
      if (q.method === 'GET' && p.includes('/v1/responses')) {
        res.writeHead(426)
        return res.end()
      }
      if (p.endsWith('/count_tokens')) return js(200, { input_tokens: 9 })
      if (q.method === 'GET' && /rate-limit-reset-credits$/.test(p)) {
        const U = usageFor(ctl(), 'codex', a)
        const n = U.credits ?? 0
        const exp = new Date((sec() + 30 * 86400) * 1000).toISOString()
        const gr = new Date((sec() - 86400) * 1000).toISOString()
        log({ resetCreditsRead: 'codex', account: a, available: n })
        return js(200, {
          available_count: n,
          total_earned_count: Math.max(1, n),
          credits:
            n > 0
              ? [{ status: 'available', expires_at: exp, granted_at: gr }]
              : [{ status: 'redeemed', expires_at: exp, granted_at: gr }]
        })
      }
      const claude = p.includes('/v1/messages')
      const codex = q.method === 'POST' && /\/responses(\/compact)?$/.test(p)
      if (claude || codex) {
        const prov = claude ? 'claude' : 'codex'
        const u = users(b, codex)
        const last = (u.at(-1) || '').replace(/\s+/g, ' ')
        const tag = tagOf(b)
        const sys = J(b.system || b.instructions || '')
        const aux =
          (claude && (b.stream === false || !b.tools?.length || /title|suggestion mode/i.test(sys.slice(0, 600))) && !/\[k:/.test(last)) ||
          last === 'Hi' ||
          (claude && !b.tools?.length) ||
          /NO_PREDICTION|ONLY the suggestion/.test(last)
        const k = ctl()
        const cfg = chatCfg(k, tag, a)
        let mode = aux ? 'ok' : cfg.mode || 'ok'
        if (!aux) log({ arrived: prov, account: a, tag, mode })
        if (cfg.hold && !aux) {
          await new Promise((r) => {
            const t = setInterval(() => {
              if ((ctl().release || []).includes(cfg.hold)) {
                clearInterval(t)
                r()
              }
            }, 60)
          })
        } else if (cfg.delayMs && !aux) {
          await new Promise((r) => setTimeout(r, cfg.delayMs))
        }
        const cfg2 = chatCfg(ctl(), tag, a)
        mode = aux ? 'ok' : cfg2.mode || mode
        log({ turn: prov, account: a, tag, aux, mode, n: u.length, last: last.slice(-900) })
        if (mode !== 'ok') {
          const curCfg = chatCfg(ctl(), tag, a)
          const at = curCfg.reset || sec() + 5 * 3600
          if (curCfg.afterRefusalUsage) {
            saveCtl((x) => {
              const ua = x.usage?.[prov]?.[a]
              if (ua) Object.assign(ua, curCfg.afterRefusalUsage)
            })
          }
          if (codex) {
            const h = {}
            if (mode === 'limit-300')
              Object.assign(h, {
                'x-codex-primary-used-percent': '100',
                'x-codex-primary-window-minutes': '300',
                'x-codex-primary-reset-at': String(at)
              })
            if (mode === 'limit-weekly')
              Object.assign(h, {
                'x-codex-primary-used-percent': '100',
                'x-codex-primary-window-minutes': '10080',
                'x-codex-primary-reset-at': String(at)
              })
            return js(
              429,
              {
                error: {
                  type: 'usage_limit_reached',
                  message: 'The usage limit has been reached',
                  plan_type: 'plus',
                  resets_at: at,
                  resets_in_seconds: Math.max(1, at - sec())
                }
              },
              h
            )
          }
          const h = {
            'anthropic-ratelimit-unified-status': 'rejected',
            'anthropic-ratelimit-unified-reset': String(at),
            'anthropic-ratelimit-unified-overage-status': 'rejected',
            'anthropic-ratelimit-unified-overage-disabled-reason': 'org_level_disabled',
            'x-should-retry': 'false'
          }
          if (mode === 'limit-300')
            Object.assign(h, {
              'anthropic-ratelimit-unified-representative-claim': 'five_hour',
              'anthropic-ratelimit-unified-5h-status': 'rejected',
              'anthropic-ratelimit-unified-5h-reset': String(at),
              'anthropic-ratelimit-unified-5h-utilization': '1.0'
            })
          return js(
            429,
            { type: 'error', error: { type: 'rate_limit_error', message: "This request would exceed your account's rate limit." } },
            h
          )
        }
        const part = last.match(/(Message|Post|Brief|Mail) [AB]/g)
        const text = aux
          ? 'NO_PREDICTION'
          : part
            ? 'Done with ' + part.join(' and ') + '.'
            : /left off|continue/i.test(last)
              ? 'Carrying on with the work.'
              : 'Ready.'
        if (codex) {
          const id = 'resp_' + Date.now() + Math.random().toString(16).slice(2, 6)
          const item = { id: 'msg_' + id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }
          return sse(res, [
            ['response.created', { response: { id, status: 'in_progress' } }],
            ['response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } }],
            ['response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text }],
            ['response.output_item.done', { output_index: 0, item }],
            [
              'response.completed',
              {
                response: {
                  id,
                  status: 'completed',
                  output: [item],
                  usage: {
                    input_tokens: 12,
                    input_tokens_details: { cached_tokens: 0 },
                    output_tokens: 8,
                    output_tokens_details: { reasoning_tokens: 0 },
                    total_tokens: 20
                  }
                }
              }
            ]
          ])
        }
        const msg = {
          id: 'msg_' + Date.now(),
          type: 'message',
          role: 'assistant',
          model: b.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 1 }
        }
        if (b.stream === false) return js(200, { ...msg, content: [{ type: 'text', text }], stop_reason: 'end_turn' })
        return sse(
          res,
          [
            ['message_start', { message: msg }],
            ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
            ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
            ['content_block_stop', { index: 0 }],
            ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
            ['message_stop', {}]
          ],
          { 'anthropic-ratelimit-unified-status': 'allowed' }
        )
      }
      if (q.method === 'GET' && /usage$/.test(p)) {
        const prov = p.includes('/oauth/') ? 'claude' : 'codex'
        const U = usageFor(ctl(), prov, a)
        log({
          usage: prov,
          account: a,
          session: U.session ?? null,
          weekly: U.weekly ?? null,
          sessionReset: U.sessionReset ?? null,
          status: U.fail ? 503 : 200,
          ua: String(q.headers['user-agent'] || '').slice(0, 30)
        })
        if (U.fail) return js(503, { error: 'unavailable' })
        const wr = U.weeklyReset || sec() + 3 * 86400
        const sr = U.sessionReset || sec() + 5 * 3600
        if (prov === 'claude') {
          return js(200, {
            five_hour: U.session == null ? null : { utilization: U.session, resets_at: new Date(sr * 1000).toISOString() },
            seven_day: { utilization: U.weekly ?? 5, resets_at: new Date(wr * 1000).toISOString() }
          })
        }
        const w = (n, s, r) => ({ used_percent: n, limit_window_seconds: s, reset_at: r, reset_after_seconds: Math.max(1, r - sec()) })
        const wk = w(U.weekly ?? 5, 604800, wr)
        return js(200, {
          plan_type: 'plus',
          rate_limit: {
            allowed: (U.session ?? 0) < 100 && (U.weekly ?? 0) < 100,
            limit_reached: (U.session ?? 0) >= 100 || (U.weekly ?? 0) >= 100,
            primary_window: U.session == null ? wk : w(U.session, 18000, sr),
            secondary_window: U.session == null ? null : wk
          }
        })
      }
      if (/accounts\/check/.test(p)) {
        const id = q.headers['chatgpt-account-id'] || (a === 'b' ? 'acct_fake_b' : 'acct_fake_a')
        const e = {
          account_id: id,
          id,
          name: a === 'b' ? 'Demo B' : 'Demo A',
          structure: 'personal',
          plan_type: 'plus',
          is_deactivated: false,
          can_access_with_session: true
        }
        return js(
          200,
          p.endsWith('/wham/accounts/check')
            ? { accounts: [e], account_ordering: [id] }
            : { accounts: { [id]: { ...e, account: e, features: [], entitlement: {} } }, account_ordering: [id] }
        )
      }
      log({ other: q.method + ' ' + p, account: a })
      js(404, { error: 'not_found' })
    })
  })
  .listen(+port, '127.0.0.1', () => log({ listening: +port }))
