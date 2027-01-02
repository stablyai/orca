/* The release pages and files the app's updater asks github.com for, from this machine. feed.mjs DIR FLAG LOG CERT KEY: DIR/<version>/<files>; offers 1.4.901 once FLAG exists. */
import fs from 'node:fs'
import https from 'node:https'
const [, , dir, flag, log, cert, key] = process.argv
const R = '/stablyai/orca/releases'
const tag = () => (fs.existsSync(flag) ? 'v1.4.901' : 'v1.4.900')
https
  .createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (q, a) => {
    const p = decodeURIComponent(new URL(q.url, 'https://github.com').pathname)
    const end = (code, head = {}, body = '') => {
      fs.appendFileSync(
        log,
        `${new Date().toISOString()} ${q.method} ${q.headers.host}${p} ${q.headers.range ?? ''} ${code}\n`
      )
      a.writeHead(code, head)
      a.end(q.method === 'HEAD' ? '' : body)
    }
    if (p === `${R}/latest`) {
      return end(302, { location: `https://github.com${R}/tag/${tag()}` })
    }
    if (p === `${R}.atom`) {
      return end(
        200,
        { 'content-type': 'application/atom+xml' },
        `<feed><entry><updated>2026-12-01T00:00:00Z</updated><link href="https://github.com${R}/tag/${tag()}"/></entry></feed>`
      )
    }
    const m = /\/releases\/download\/v(1\.4\.90[01])\/([\w.-]+)$/.exec(p),
      f = m && `${dir}/${m[1]}/${m[2]}`
    if (!f || !fs.existsSync(f)) {
      return end(404)
    }
    const size = fs.statSync(f).size,
      r = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? '')
    const from = r ? +r[1] : 0,
      to = r && r[2] ? Math.min(+r[2], size - 1) : size - 1
    fs.appendFileSync(
      log,
      `${new Date().toISOString()} ${q.method} ${m[1]}/${m[2]} ${q.headers.range ?? ''} ${to - from + 1}\n`
    )
    a.writeHead(r ? 206 : 200, {
      'content-length': to - from + 1,
      'accept-ranges': 'bytes',
      ...(r ? { 'content-range': `bytes ${from}-${to}/${size}` } : {})
    })
    if (q.method === 'HEAD') {
      return a.end()
    }
    fs.createReadStream(f, { start: from, end: to }).pipe(a)
  })
  .listen(443, '127.0.0.1')
