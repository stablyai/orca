// Local loopback mock server for Antigravity usage and model turns; refuses all external proxy traffic.
import http from 'node:http'
import fs from 'node:fs'

const port = Number(process.argv[2])
const homeDir = process.argv[3]
const J = JSON.stringify
const log = (x) => fs.appendFileSync(homeDir + '\\requests.jsonl', J({ at: Date.now(), ...x }) + '\n')
const ctl = () => JSON.parse(fs.readFileSync(homeDir + '\\ctl.json', 'utf8'))

const server = http.createServer((req, res) => {
  if (/^https?:\/\//i.test(req.url || '')) {
    log({ refused: (req.url || '').split('?')[0] })
    res.writeHead(503)
    res.end('refused')
    return
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    try {
      const c = ctl()
      if (req.method === 'GET' && url.pathname === '/agy/usage') {
        const acc = url.searchParams.get('acc') || '?'
        const u = c.usage?.[acc] || { gemini5h: 0.8, geminiWeekly: 0.8, tp5h: 0.8, tpWeekly: 0.8 }
        const resetIso = new Date(u.resetAt || Date.now() + (u.resetSec || 4 * 3600) * 1000).toISOString()
        const tpResetIso = new Date(u.tpResetAt || u.resetAt || Date.now() + (u.resetSec || 4 * 3600) * 1000).toISOString()
        const weeklyResetIso = new Date(Date.now() + 3 * 86400 * 1000).toISOString()
        const payload = {
          gemini5h: u.gemini5h,
          geminiWeekly: u.geminiWeekly,
          tp5h: u.tp5h,
          tpWeekly: u.tpWeekly,
          resetIso,
          tpResetIso,
          weeklyResetIso
        }
        log({ usage: 'antigravity', acc, told: u, tpResetIso })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(J(payload))
        return
      }
      if (req.method === 'POST' && url.pathname === '/agy/turn') {
        const p = JSON.parse(body)
        const promptText = String(p.promptText || '')
        const isTrigger = /TRIGGER_LIMIT/.test(promptText)
        const isContinue = /continue where you left off/i.test(promptText)
        const isAux = !isTrigger && !isContinue && !/QASTART|Fern/i.test(promptText)
        const accCfg = c.turn?.[p.acc] || {}
        const shouldLimit = Boolean(accCfg.limit && (isTrigger || accCfg.alwaysLimit))
        log({
          model: 'antigravity',
          acc: p.acc,
          liveAcc: p.liveAcc,
          sessionId: p.sessionId,
          modelId: p.model,
          turn: p.turn,
          isTrigger,
          isContinue,
          isAux,
          limit: shouldLimit,
          promptPreview: promptText.slice(0, 180)
        })
        res.writeHead(200, { 'content-type': 'application/json' })
        if (shouldLimit) {
          res.end(J({ limit: true, resetIn: accCfg.resetIn || '4h0m0s' }))
        } else {
          res.end(J({ limit: false, text: `Standin reply from account ${p.acc} (${p.sessionId}).` }))
        }
        return
      }
      log({ other: `${req.method} ${url.pathname}` })
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    } catch (e) {
      log({ broken: String(e), url: req.url })
      res.writeHead(500)
      res.end('{}')
    }
  })
})

server.on('connect', (req, sock) => {
  log({ refusedConnect: req.url })
  sock.end('HTTP/1.1 503 Refused\r\nConnection: close\r\n\r\n')
})

server.listen(port, '127.0.0.1', () => log({ listening: port }))
