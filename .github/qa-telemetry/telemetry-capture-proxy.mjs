#!/usr/bin/env node
// Local loopback-only HTTP CONNECT + TLS capture server for telemetry verification.
// ONLY accepts CONNECT us.i.posthog.com:443, terminates TLS locally with a self-signed cert,
// parses POST /batch/ (gzip or plain JSON), appends captured events to a JSONL log,
// and rejects every other host with 403 Forbidden. Zero outbound sockets anywhere.

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import tls from 'node:tls'
import zlib from 'node:zlib'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k.startsWith('--')) {
      const name = k.slice(2)
      const val = argv[i + 1]
      if (val === undefined || val.startsWith('--')) out[name] = true
      else {
        out[name] = val
        i++
      }
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const port = Number(args.port || 0)
const dir = path.resolve(args.dir || process.cwd())
const logPath = path.resolve(args.log || path.join(dir, 'telemetry-capture.jsonl'))
const readyPath = args['ready-file'] ? path.resolve(args['ready-file']) : null
const allowedHosts = new Set(
  String(args['allow-hosts'] || 'us.i.posthog.com:443')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
)

fs.mkdirSync(dir, { recursive: true })
fs.mkdirSync(path.dirname(logPath), { recursive: true })

function ensureTlsCert(certDir) {
  const keyPath = path.join(certDir, 'capture-key.pem')
  const certPath = path.join(certDir, 'capture-cert.pem')
  const spkiPath = path.join(certDir, 'capture-spki.txt')
  if (fs.existsSync(keyPath) && fs.existsSync(certPath) && fs.existsSync(spkiPath)) {
    return {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
      certPath,
      spki: fs.readFileSync(spkiPath, 'utf8').trim()
    }
  }
  let opensslBin = process.env.OPENSSL_BIN || 'openssl'
  if (process.platform === 'win32' && !process.env.OPENSSL_BIN) {
    const winCandidates = [
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
      'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'
    ]
    const found = winCandidates.find((p) => fs.existsSync(p))
    if (found) opensslBin = found
  }
  const cnfPath = path.join(certDir, 'capture-openssl.cnf')
  fs.writeFileSync(
    cnfPath,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_ext',
      'prompt = no',
      '[dn]',
      'CN = us.i.posthog.com',
      '[v3_ext]',
      'subjectAltName = DNS:us.i.posthog.com,DNS:localhost,IP:127.0.0.1',
      'basicConstraints = critical,CA:TRUE',
      'keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign',
      'extendedKeyUsage = serverAuth'
    ].join('\n') + '\n'
  )
  execFileSync(
    opensslBin,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '7',
      '-config',
      cnfPath
    ],
    { stdio: 'pipe' }
  )
  const certPem = fs.readFileSync(certPath)
  const x509 = new crypto.X509Certificate(certPem)
  const spkiDer = x509.publicKey.export({ type: 'spki', format: 'der' })
  const spki = crypto.createHash('sha256').update(spkiDer).digest('base64')
  fs.writeFileSync(spkiPath, `${spki}\n`)
  return { key: fs.readFileSync(keyPath), cert: certPem, certPath, spki }
}

function appendLog(record) {
  fs.appendFileSync(logPath, `${JSON.stringify({ ts: Date.now(), ...record })}\n`)
}

function parseHttpRequest(buf) {
  const headerEnd = buf.indexOf('\r\n\r\n')
  if (headerEnd < 0) return null
  const headStr = buf.subarray(0, headerEnd).toString('latin1')
  const lines = headStr.split('\r\n')
  const [method = '', rawPath = '/', httpVer = 'HTTP/1.1'] = lines[0].split(' ')
  const headers = {}
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(':')
    if (idx > 0) {
      headers[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim()
    }
  }
  const rest = buf.subarray(headerEnd + 4)
  if ((headers['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
    let offset = 0
    const chunks = []
    while (true) {
      const nl = rest.indexOf('\r\n', offset)
      if (nl < 0) return null
      const sizeHex = rest.subarray(offset, nl).toString('ascii').split(';')[0].trim()
      const size = Number.parseInt(sizeHex, 16)
      if (!Number.isFinite(size)) return null
      offset = nl + 2
      if (size === 0) {
        if (rest.length < offset + 2) return null
        return {
          method,
          path: rawPath,
          httpVer,
          headers,
          body: Buffer.concat(chunks),
          consumed: headerEnd + 4 + offset + 2
        }
      }
      if (rest.length < offset + size + 2) return null
      chunks.push(rest.subarray(offset, offset + size))
      offset += size + 2
    }
  }
  const contentLen = Number.parseInt(headers['content-length'] || '0', 10) || 0
  if (rest.length < contentLen) return null
  return {
    method,
    path: rawPath,
    httpVer,
    headers,
    body: rest.subarray(0, contentLen),
    consumed: headerEnd + 4 + contentLen
  }
}

function decodeBody(body, headers) {
  const enc = (headers['content-encoding'] || '').toLowerCase()
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(body).toString('utf8')
    if (enc.includes('deflate')) return zlib.inflateSync(body).toString('utf8')
    if (enc.includes('br')) return zlib.brotliDecompressSync(body).toString('utf8')
  } catch {
    // Fallback below if content-encoding lied or payload was already plain JSON.
  }
  return body.toString('utf8')
}

const tlsCreds = ensureTlsCert(dir)
const tlsContext = tls.createSecureContext({ key: tlsCreds.key, cert: tlsCreds.cert })

const server = http.createServer((req, res) => {
  appendLog({
    type: 'blocked_http',
    method: req.method,
    url: req.url,
    host: req.headers.host || null,
    remoteAddress: req.socket.remoteAddress
  })
  res.writeHead(403, { 'Content-Type': 'text/plain' })
  res.end('Blocked by local capture proxy\n')
})

server.on('connect', (req, clientSocket, head) => {
  const target = String(req.url || '').toLowerCase()
  const remoteAddress = clientSocket.remoteAddress || '127.0.0.1'
  clientSocket.on('error', () => {})

  if (!allowedHosts.has(target)) {
    appendLog({ type: 'blocked_connect', target, remoteAddress })
    clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    clientSocket.destroy()
    return
  }

  clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  const tlsSocket = new tls.TLSSocket(clientSocket, {
    isServer: true,
    secureContext: tlsContext
  })
  tlsSocket.on('error', (err) => {
    appendLog({ type: 'tls_error', target, error: String(err?.message || err) })
  })
  if (head && head.length > 0) {
    clientSocket.unshift(head)
  }

  let recvBuf = Buffer.alloc(0)
  tlsSocket.on('data', (chunk) => {
    recvBuf = Buffer.concat([recvBuf, chunk])
    while (recvBuf.length > 0) {
      const parsed = parseHttpRequest(recvBuf)
      if (!parsed) break
      recvBuf = recvBuf.subarray(parsed.consumed)
      const text = decodeBody(parsed.body, parsed.headers)
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        // Non-JSON payload recorded raw below.
      }
      const events = Array.isArray(json?.batch)
        ? json.batch
        : json && typeof json.event === 'string'
          ? [json]
          : []
      appendLog({
        type: 'telemetry_request',
        target,
        method: parsed.method,
        path: parsed.path,
        remoteAddress,
        api_key: json?.api_key ?? null,
        eventCount: events.length,
        eventNames: events.map((e) => e?.event ?? null),
        rawLength: text.length
      })
      for (const ev of events) {
        appendLog({
          type: 'telemetry_event',
          target,
          remoteAddress,
          api_key: json?.api_key ?? null,
          event: ev?.event ?? null,
          distinct_id: ev?.distinct_id ?? ev?.properties?.distinct_id ?? null,
          properties: ev?.properties ?? {}
        })
      }
      const respBody = '{"status":1}'
      tlsSocket.write(
        `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${respBody.length}\r\nConnection: keep-alive\r\n\r\n${respBody}`
      )
    }
  })
})

server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  const info = {
    pid: process.pid,
    host: '127.0.0.1',
    port: addr.port,
    spki: tlsCreds.spki,
    certPath: tlsCreds.certPath,
    logPath
  }
  appendLog({ type: 'proxy_started', port: addr.port, pid: process.pid })
  if (readyPath) {
    fs.writeFileSync(readyPath, JSON.stringify(info, null, 2))
  }
  process.stdout.write(`${JSON.stringify(info)}\n`)
})

function shutdown() {
  appendLog({ type: 'proxy_stopped', pid: process.pid })
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 500).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
