#!/usr/bin/env node
// Deterministic Orca desktop stand-in for HarmonyOS client development.
// Speaks E2EE v2 (AES-256-GCM), serves the built mobile web bundle, and answers a small RPC subset.
import { createHash, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto'
import { brotliDecompressSync } from 'node:zlib'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const requireFromMobile = createRequire(resolve(process.cwd(), 'mobile/package.json'))
const { WebSocketServer } = requireFromMobile('ws')
const nacl = requireFromMobile('tweetnacl')

const args = process.argv.slice(2)
function readFlag(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}

const port = Number(readFlag('--port', '6799'))
const bundleDir = resolve(readFlag('--bundle', 'out/mobile-web'))
const advertiseEndpoint = readFlag('--advertise', `ws://10.0.2.2:${port}`)
const DEVICE_TOKEN = 'mock-device-token'
const DEVICE_ID = 'test-device-1'
const RUNTIME_ID = 'test-runtime-1'

const serverKeys = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1))
const serverPublicKeyB64 = Buffer.from(serverKeys.publicKey).toString('base64')

function sha256(data) {
  return new Uint8Array(createHash('sha256').update(data).digest())
}

function utf8(value) {
  return new TextEncoder().encode(value)
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function u32(value) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, false)
  return bytes
}

function u32List(values) {
  return concat([u32(values.length), ...values.map(u32)])
}

function stringList(values) {
  return concat([
    u32(values.length),
    ...values.map((value) => {
      const encoded = utf8(value)
      return concat([u32(encoded.length), encoded])
    })
  ])
}

function encodeTranscript(hello, ready) {
  const clientPublicKey = Buffer.from(hello.clientPublicKeyB64, 'base64')
  const desktopPublicKey = Buffer.from(ready.desktopPublicKeyB64, 'base64')
  const clientNonce = Buffer.from(hello.clientNonceB64, 'base64')
  const desktopNonce = Buffer.from(ready.desktopNonceB64, 'base64')
  const contextFields = (prefix, context) => [
    [`${prefix}.context.protocol`, utf8(context.protocol)],
    [`${prefix}.context.initiator`, utf8(context.initiator)],
    [`${prefix}.context.responder`, utf8(context.responder)],
    [`${prefix}.context.transport`, utf8(context.transport)],
    [`${prefix}.context.relay-host-id`, utf8(context.relayHostId ?? '')]
  ]
  const fields = [
    ['domain', utf8('orca-mobile-e2ee/v2/transcript')],
    ['mobile-to-desktop.type', utf8(hello.type)],
    ['mobile-to-desktop.version', u32(hello.v)],
    ['mobile-to-desktop.client-public-key', clientPublicKey],
    ['mobile-to-desktop.client-nonce', clientNonce],
    ['mobile-to-desktop.capabilities.framing', u32List(hello.capabilities.framing)],
    ['mobile-to-desktop.capabilities.payload-kinds', stringList(hello.capabilities.payloadKinds)]
  ]
  if (hello.capabilities.ciphers) {
    fields.push([
      'mobile-to-desktop.capabilities.ciphers',
      stringList(hello.capabilities.ciphers)
    ])
  }
  fields.push(
    ...contextFields('mobile-to-desktop', hello.context),
    ['desktop-to-mobile.type', utf8(ready.type)],
    ['desktop-to-mobile.version', u32(ready.v)],
    ['desktop-to-mobile.desktop-public-key', desktopPublicKey],
    ['desktop-to-mobile.client-nonce-echo', clientNonce],
    ['desktop-to-mobile.desktop-nonce', desktopNonce],
    ['desktop-to-mobile.selection.framing', u32(ready.selection.framing)],
    ['desktop-to-mobile.selection.payload-kinds', stringList(ready.selection.payloadKinds)]
  )
  if (ready.selection.cipher) {
    fields.push(['desktop-to-mobile.selection.cipher', utf8(ready.selection.cipher)])
  }
  fields.push(...contextFields('desktop-to-mobile', ready.context))
  return concat(
    fields.map(([name, value]) =>
      concat([u32(utf8(name).length), utf8(name), u32(value.length), value])
    )
  )
}

function header(sessionId, direction, kind, counter) {
  const bytes = new Uint8Array(42)
  bytes.set(sessionId, 0)
  bytes[32] = direction
  bytes[33] = kind
  let remaining = BigInt(counter)
  for (let index = 7; index >= 0; index--) {
    bytes[34 + index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

function aesIv(sessionId, direction, kind, counter) {
  const iv = new Uint8Array(12)
  iv[0] = sessionId[0]
  iv[1] = sessionId[1]
  iv[2] = 2
  iv[3] = (direction << 1) | kind
  let remaining = BigInt(counter)
  for (let index = 7; index >= 0; index--) {
    iv[4 + index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return iv
}

function sealFrame(payload, key, sessionId, direction, kind, counter) {
  const iv = aesIv(sessionId, direction, kind, counter)
  const aad = header(sessionId, direction, kind, counter)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(payload)), cipher.final()])
  const tag = cipher.getAuthTag()
  const out = new Uint8Array(12 + 16 + ciphertext.length)
  out.set(iv, 0)
  out.set(tag, 12)
  out.set(ciphertext, 28)
  return out
}

function openFrame(frame, key, sessionId, direction, kind, counter) {
  if (frame.length < 28) {
    return null
  }
  const iv = aesIv(sessionId, direction, kind, counter)
  for (let index = 0; index < 12; index++) {
    if (frame[index] !== iv[index]) {
      return null
    }
  }
  const tag = frame.subarray(12, 28)
  const ciphertext = frame.subarray(28)
  try {
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    decipher.setAAD(Buffer.from(header(sessionId, direction, kind, counter)))
    decipher.setAuthTag(Buffer.from(tag))
    return new Uint8Array(Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()]))
  } catch {
    return null
  }
}

const manifestPath = join(bundleDir, 'manifest.json')
if (!existsSync(manifestPath)) {
  console.error(`[test-host] missing mobile web bundle manifest: ${manifestPath}`)
  console.error('[test-host] run `pnpm build:mobile-web` in the repo root first')
  process.exit(1)
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const CHUNK_BYTES = 48 * 1024
const assetsByPath = new Map(manifest.assets.map((asset) => [asset.path, asset]))

function bundleWindow(params) {
  if (params.buildId !== manifest.buildId) {
    throw new Error('mobile_web_bundle_build_changed')
  }
  const asset = assetsByPath.get(params.path)
  if (!asset) {
    throw new Error('mobile_web_bundle_asset_unknown')
  }
  if (params.offset % CHUNK_BYTES !== 0 || (params.offset > 0 && params.offset >= asset.byteLength)) {
    throw new Error('mobile_web_bundle_offset_invalid')
  }
  let data
  try {
    data = readFileSync(join(bundleDir, asset.path))
  } catch (error) {
    if (error?.code === 'ENOENT' && asset.brotliByteLength !== undefined) {
      data = brotliDecompressSync(readFileSync(join(bundleDir, `${asset.path}.br`)))
    } else {
      throw error
    }
  }
  const window = data.subarray(params.offset, params.offset + CHUNK_BYTES)
  return {
    buildId: manifest.buildId,
    path: asset.path,
    offset: params.offset,
    assetByteLength: asset.byteLength,
    sha256: asset.sha256,
    eof: params.offset + window.byteLength >= asset.byteLength,
    dataBase64: window.toString('base64')
  }
}

const STATUS_CAPABILITIES = [
  'mobileWeb.bundle.v1',
  'pairing.ticket-exchange.v1',
  'pairing.e2ee-v2-aes256gcm.v1',
  'pairing.e2ee-v2-token-capabilities.v1',
  'pairing.e2ee-v2-framing.v1',
  'runtime.binary-channels.v1'
]

const TEST_NOW = Date.now()
const TEST_REPO = {
  id: 'repo-demo',
  path: '/tmp/demo',
  displayName: 'demo',
  badgeColor: '#3B82F6',
  addedAt: TEST_NOW - 7_200_000,
  kind: 'git',
  worktreeBaseRef: 'main'
}
const TEST_WORKTREE = {
  workspaceKind: 'git',
  worktreeId: 'wt-demo',
  repoId: 'repo-demo',
  hostId: 'local',
  terminalPlatform: 'darwin',
  repo: 'demo',
  path: '/tmp/demo',
  branch: 'main',
  isArchived: false,
  isMainWorktree: true,
  hasHostSidebarActivity: false,
  parentWorktreeId: null,
  childWorktreeIds: [],
  displayName: 'demo',
  workspaceStatus: 'idle',
  sortOrder: 0,
  createdAt: TEST_NOW - 3_600_000,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  comment: '',
  isPinned: false,
  isActive: true,
  unread: false,
  liveTerminalCount: 1,
  hasAttachedPty: true,
  lastOutputAt: TEST_NOW,
  preview: 'hello from test host',
  status: 'inactive',
  agents: []
}

const TEST_WORKTREE_RECORD = {
  ...TEST_WORKTREE,
  id: 'wt-demo',
  head: '0000000000000000000000000000000000000000',
  isBare: false,
  isUnread: false,
  lastActivityAt: TEST_NOW,
  lineage: null,
  git: {
    path: '/tmp/demo',
    head: '0000000000000000000000000000000000000000',
    branch: 'main',
    isBare: false,
    isMainWorktree: true
  }
}

const TEST_TERMINAL_TAB = {
  type: 'terminal',
  id: 'tab-1',
  title: 'Terminal 1',
  parentTabId: 'tab-1',
  leafId: 'leaf-1',
  ptyId: 'pty-1',
  isActive: true,
  status: 'ready',
  terminal: 'term-1'
}

function testSessionTabsSnapshot() {
  return {
    worktree: 'id:wt-demo',
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: 'tab-1',
    activeTabType: 'terminal',
    tabs: [TEST_TERMINAL_TAB]
  }
}

function handleRpc(connection, request) {
  const { id, method } = request
  const params = request.params ?? {}
  const send = (response) => connection.sendJson({ id, ...response })
  try {
    if (method === 'status.get') {
      if (params.probe === true) {
        send({ ok: true, result: { runtimeId: RUNTIME_ID, graphStatus: 'ready' } })
        return
      }
      send({
        ok: true,
        result: {
          protocolVersion: 3,
          minCompatibleMobileVersion: 2,
          appVersion: '1.4.214-test',
          runtimeId: RUNTIME_ID,
          machineName: 'Orca Test Host',
          hostPlatform: 'darwin',
          hostMachine: { kind: 'laptop', model: 'Test Mac' },
          hostDescriptor: { installationId: 'test-installation' },
          capabilities: STATUS_CAPABILITIES,
          agentSessionsHidden: false
        }
      })
      return
    }
    if (method === 'runtime.clientCapabilities.update') {
      send({ ok: true, result: null })
      return
    }
    if (method === 'pairing.exchangeTicket') {
      send({ ok: true, result: { deviceId: DEVICE_ID } })
      return
    }
    if (method === 'mobileWeb.bundle.manifest') {
      send({
        ok: true,
        result: {
          manifest,
          chunkBytes: CHUNK_BYTES,
          rangeBytes: CHUNK_BYTES
        }
      })
      return
    }
    if (method === 'mobileWeb.bundle.chunk') {
      send({ ok: true, result: bundleWindow(params) })
      return
    }
    if (method === 'mobileWeb.bundle.range') {
      const window = bundleWindow(params)
      send({ ok: true, result: { ...window, encoding: 'identity' } })
      return
    }
    if (method === 'mobileWeb.bundle.localeCatalog') {
      const catalog = (manifest.catalogs ?? []).find((entry) => entry.locale === params.locale)
      if (!catalog) {
        throw new Error('mobile_web_bundle_asset_unknown')
      }
      if (params.knownSha256 === catalog.sha256) {
        send({ ok: true, result: { locale: catalog.locale, sha256: catalog.sha256, catalog: null } })
        return
      }
      const parsed = JSON.parse(readFileSync(join(bundleDir, catalog.path), 'utf8'))
      send({
        ok: true,
        result: { locale: catalog.locale, sha256: catalog.sha256, catalog: parsed }
      })
      return
    }
    if (method === 'terminal.subscribe') {
      const streamId = connection.nextTerminalStreamId()
      connection.sendStream(id, {
        type: 'subscribed',
        streamId,
        lines: [],
        truncated: false,
        cols: 100,
        rows: 30
      })
      connection.sendTerminalBinary(
        2,
        streamId,
        Buffer.from(JSON.stringify({ cols: 100, rows: 30 }), 'utf8')
      )
      connection.sendTerminalBinary(
        3,
        streamId,
        Buffer.from('\u001b[32mhello from test host\u001b[0m\r\n$ ', 'utf8')
      )
      connection.sendTerminalBinary(4, streamId, Buffer.alloc(0))
      return
    }
    if (method === 'terminal.unsubscribe') {
      send({ ok: true, result: null })
      return
    }
    if (method === 'terminal.list') {
      send({
        ok: true,
        result: {
          terminals: [
            { handle: 'term-1', title: 'Terminal 1', isActive: true, connected: true }
          ]
        }
      })
      return
    }
    if (method === 'terminal.send') {
      const text = typeof params.text === 'string' ? params.text : ''
      send({ ok: true, result: { send: { accepted: true } } })
      if (text.length > 0) {
        connection.sendTerminalBinary(1, connection.lastTerminalStreamId, Buffer.from(text, 'utf8'))
      }
      return
    }
    if (method === 'terminal.updateViewport') {
      send({ ok: true, result: { updated: true, applied: true } })
      return
    }
    if (method === 'terminal.openInputSession') {
      send({ ok: true, result: { inputSessionId: null } })
      return
    }
    if (
      method === 'terminal.focus' ||
      method === 'terminal.setDisplayMode' ||
      method === 'terminal.setAutoRestoreFit' ||
      method === 'terminal.getAutoRestoreFit' ||
      method === 'worktree.activate'
    ) {
      send({ ok: true, result: null })
      return
    }
    if (method === 'session.tabs.list') {
      send({ ok: true, result: testSessionTabsSnapshot() })
      return
    }
    if (method === 'session.tabs.subscribe') {
      connection.sendStream(id, { type: 'ready', subscriptionId: 'tabs-sub-1' })
      connection.sendStream(id, { type: 'snapshot', ...testSessionTabsSnapshot() })
      return
    }
    if (method === 'session.tabs.unsubscribe') {
      send({ ok: true, result: null })
      return
    }
    if (method === 'runtime.clientEvents.subscribe') {
      connection.sendStream(id, { type: 'ready', subscriptionId: 'events-sub-1' })
      return
    }
    if (method === 'runtime.clientEvents.unsubscribe') {
      send({ ok: true, result: null })
      return
    }
    if (method === 'worktree.ps') {
      send({
        ok: true,
        result: {
          worktrees: [TEST_WORKTREE],
          totalCount: 1,
          truncated: false,
          snapshotId: 'snap-test-1',
          installationId: 'test-installation'
        }
      })
      return
    }
    if (method === 'worktree.show') {
      send({ ok: true, result: { worktree: TEST_WORKTREE_RECORD } })
      return
    }
    if (method === 'repo.list') {
      send({ ok: true, result: { repos: [TEST_REPO] } })
      return
    }
    if (method === 'projectGroup.list') {
      send({ ok: true, result: { groups: [] } })
      return
    }
    if (method === 'mobileRelay.projectSections') {
      send({ ok: true, result: { catalog: null } })
      return
    }
    console.log('[test-host] unhandled rpc ' + method)
    send({ ok: false, error: { code: 'method_not_found', message: `Unknown method: ${method}` } })
  } catch (error) {
    send({
      ok: false,
      error: { code: error.message, message: error.message }
    })
  }
}

class Connection {
  constructor(ws) {
    this.ws = ws
    this.phase = 'await-ready'
    this.session = null
    this.inboundCounter = 0
    this.outboundCounter = 0
    this.terminalSeq = 0
    this.terminalStreamSeq = 0
    this.lastTerminalStreamId = 1
  }

  sendRawText(text) {
    this.ws.send(text)
  }

  sealTextObject(value) {
    const sealed = sealFrame(
      utf8(JSON.stringify(value)),
      this.session.desktopToMobileKey,
      this.session.sessionId,
      1,
      0,
      this.outboundCounter
    )
    this.outboundCounter += 1
    return Buffer.from(sealed).toString('base64')
  }

  sendJson(value) {
    this.sendRawText(this.sealTextObject(value))
  }

  sendStream(id, result) {
    this.sendJson({ id, ok: true, streaming: true, result, _meta: { runtimeId: RUNTIME_ID } })
  }

  nextTerminalStreamId() {
    this.terminalStreamSeq += 1
    this.lastTerminalStreamId = this.terminalStreamSeq
    return this.terminalStreamSeq
  }

  sendTerminalBinary(opcode, streamId, payload) {
    const payloadBytes = payload instanceof Uint8Array ? payload : utf8(String(payload))
    const frame = new Uint8Array(16 + payloadBytes.length)
    const view = new DataView(frame.buffer)
    view.setUint8(0, 0x74)
    view.setUint8(1, 1)
    view.setUint8(2, opcode)
    view.setUint8(3, 0)
    view.setUint32(4, streamId, true)
    const seq = this.terminalSeq++
    view.setUint32(8, Math.floor(seq / 0x100000000), true)
    view.setUint32(12, seq >>> 0, true)
    frame.set(payloadBytes, 16)
    const sealed = sealFrame(
      frame,
      this.session.desktopToMobileKey,
      this.session.sessionId,
      1,
      1,
      this.outboundCounter
    )
    this.outboundCounter += 1
    this.ws.send(Buffer.from(sealed), { binary: true })
  }

  sendTerminalOutput(streamId, text) {
    this.sendTerminalBinary(1, streamId, Buffer.from(text, 'utf8'))
  }

  handleText(text) {
    if (this.phase === 'await-ready') {
      let hello
      try {
        hello = JSON.parse(text)
      } catch {
        this.ws.close(4001, 'invalid hello')
        return
      }
      if (
        hello.type !== 'e2ee_hello' ||
        hello.v !== 2 ||
        hello.context?.transport !== 'direct' ||
        hello.context?.relayHostId !== undefined
      ) {
        this.ws.close(4001, 'invalid e2ee_hello')
        return
      }
      const offeredCiphers = Array.isArray(hello.capabilities?.ciphers)
        ? hello.capabilities.ciphers
        : null
      if (!offeredCiphers || !offeredCiphers.includes('aes-256-gcm')) {
        this.ws.close(4001, 'aes-256-gcm required')
        return
      }
      const ready = {
        type: 'e2ee_ready',
        v: 2,
        desktopPublicKeyB64: serverPublicKeyB64,
        clientNonceB64: hello.clientNonceB64,
        desktopNonceB64: Buffer.from(new Uint8Array(32).fill(4)).toString('base64'),
        selection: {
          framing: 2,
          payloadKinds: ['text', 'binary'],
          cipher: 'aes-256-gcm'
        },
        context: hello.context
      }
      const transcript = encodeTranscript(hello, ready)
      const sharedSecret = nacl.box.before(
        Buffer.from(hello.clientPublicKeyB64, 'base64'),
        serverKeys.secretKey
      )
      const transcriptHash = sha256(transcript)
      const salt = sha256(
        concat([
          utf8('orca-mobile-e2ee/v2/salt\0'),
          Buffer.from(hello.clientNonceB64, 'base64'),
          Buffer.from(ready.desktopNonceB64, 'base64')
        ])
      )
      const info = concat([utf8('orca-mobile-e2ee/v2/session\0'), transcriptHash])
      const expanded = new Uint8Array(hkdfSync('sha256', sharedSecret, salt, info, 96))
      this.session = {
        mobileToDesktopKey: expanded.slice(0, 32),
        desktopToMobileKey: expanded.slice(32, 64),
        sessionId: expanded.slice(64, 96),
        transcriptHashB64: Buffer.from(transcriptHash).toString('base64')
      }
      this.phase = 'await-auth'
      this.sendRawText(JSON.stringify(ready))
      console.log('[test-host] e2ee ready sent')
      return
    }
    if (this.phase === 'await-auth') {
      let frame
      try {
        frame = Buffer.from(text, 'base64')
      } catch {
        this.ws.close(4001, 'bad auth frame')
        return
      }
      const plaintext = openFrame(
        frame,
        this.session.mobileToDesktopKey,
        this.session.sessionId,
        0,
        0,
        this.inboundCounter
      )
      if (plaintext === null) {
        this.ws.close(4001, 'auth decrypt failed')
        return
      }
      this.inboundCounter += 1
      let auth
      try {
        auth = JSON.parse(new TextDecoder().decode(plaintext))
      } catch {
        this.ws.close(4001, 'auth json failed')
        return
      }
      if (
        auth.type !== 'e2ee_auth' ||
        auth.v !== 2 ||
        auth.transcriptHashB64 !== this.session.transcriptHashB64 ||
        auth.deviceToken !== DEVICE_TOKEN
      ) {
        this.sendJson({ type: 'e2ee_error', code: 'unauthorized' })
        this.ws.close(4001, 'unauthorized')
        return
      }
      this.phase = 'connected'
      this.sendJson({
        type: 'e2ee_authenticated',
        v: 2,
        transcriptHashB64: this.session.transcriptHashB64
      })
      console.log('[test-host] authenticated')
      return
    }
    if (this.phase !== 'connected') {
      return
    }
    let frame
    try {
      frame = Buffer.from(text, 'base64')
    } catch {
      return
    }
    const plaintext = openFrame(
      frame,
      this.session.mobileToDesktopKey,
      this.session.sessionId,
      0,
      0,
      this.inboundCounter
    )
    if (plaintext === null) {
      console.log('[test-host] failed to open text frame')
      return
    }
    this.inboundCounter += 1
    let request
    try {
      request = JSON.parse(new TextDecoder().decode(plaintext))
    } catch {
      return
    }
    if (request.deviceToken !== undefined && request.deviceToken !== DEVICE_TOKEN) {
      this.sendJson({
        id: request.id ?? 'unknown',
        ok: false,
        error: { code: 'unauthorized', message: 'Invalid device token' }
      })
      return
    }
    handleRpc(this, request)
  }

  handleBinary(data) {
    if (this.phase !== 'connected') {
      return
    }
    const bytes = new Uint8Array(data)
    const plaintext = openFrame(
      bytes,
      this.session.mobileToDesktopKey,
      this.session.sessionId,
      0,
      1,
      this.inboundCounter
    )
    if (plaintext === null) {
      console.log('[test-host] failed to open binary frame')
      return
    }
    this.inboundCounter += 1
  }
}

const server = new WebSocketServer({ host: '0.0.0.0', port })
server.on('connection', (ws) => {
  console.log('[test-host] client connected')
  const connection = new Connection(ws)
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      connection.handleBinary(data)
      return
    }
    connection.handleText(data.toString('utf8'))
  })
  ws.on('close', (code, reason) => {
    console.log(`[test-host] client closed ${code} ${reason?.toString?.() ?? ''}`)
  })
  ws.on('error', (error) => {
    console.log('[test-host] socket error', error)
  })
})

const offer = {
  v: 2,
  endpoint: advertiseEndpoint,
  deviceToken: DEVICE_TOKEN,
  publicKeyB64: serverPublicKeyB64,
  pairedDeviceId: DEVICE_ID
}
const code = Buffer.from(JSON.stringify(offer), 'utf8').toString('base64url')
const pairUrl = `orca://pair?code=${code}`
console.log(`[test-host] listening on :${port}`)
console.log(`[test-host] bundle buildId=${manifest.buildId} assets=${manifest.assets.length}`)
console.log(`[test-host] desktopPublicKeyB64=${serverPublicKeyB64}`)
console.log(`[test-host] pairing code=${code}`)
console.log(`[test-host] pairing url=${pairUrl}`)
