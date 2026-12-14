import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { ServerResponse } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botFailure, botFailureEnglish } from '../../../shared/bots/bot-failure-copy'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  botToolCredentialsTransaction,
  changeBotToolCredentials,
  commitBotToolOAuth,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bot-tool-credentials'
import {
  commitBotToolOAuthAsync,
  forgetBotToolCredentialsAsync
} from '../bot-tool-credentials-async'
import { readBotToolDetails } from '../bot-tool-details'
import { botToolsPath } from '../bot-tools-path'
import { onBotToolSignInChanged } from '../bot-tool-sign-in-changed'
import { botToolProblems, listBotTools, updateBotTool, type BotToolsHome } from '../bot-tools-host'
import { BotToolRelay } from '../tool-relay/bot-tool-relay'
import {
  call,
  closeUpstreams,
  installFakeSealingStore,
  json,
  upstream,
  writeToolsFile,
  type Seen
} from '../tool-relay/bot-tool-relay.test-fixtures'
import {
  _resetLostBotToolLoginsForTests,
  _setLostBotToolLoginProbeDeadlineForTests,
  BOT_TOOL_LOST_LOGIN,
  lostBotToolLoginFix,
  reconcileAdoptedPrivateAuthTrust
} from './bot-tool-lost-login'
import { setBotToolOAuthDeps } from './bot-tool-oauth'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import { settleBotToolRevocations } from './bot-tool-oauth-revoke'
import { ownedSignInKey } from './bot-tool-owned-sign-in'

const dirs: string[] = []
let relay: BotToolRelay

const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

// An agent with no CLI check, so nothing here starts a process.
const home = (folder: string): BotToolsHome => ({
  botId: 'agent-1',
  folder,
  signInFolder: join(folder, 'sign-in'),
  otherBotFolders: [],
  agent: 'pi'
})

const INITIALIZE = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'

/** A server that is its own authorization server, as Context7 is; `held` holds its answers. */
type ServerMode = 'sign-in' | 'key' | 'down' | 'silent'

async function signInServer(
  mcpStatus = 401,
  held: Promise<void> = Promise.resolve(),
  mode: () => ServerMode = () => 'sign-in'
): Promise<{ url: string; seen: Seen[] }> {
  let base = ''
  const server = await upstream((seen, res) => {
    const now = mode()
    if (now === 'silent') {
      return
    }
    if (now !== 'sign-in') {
      // Down: a 5xx. Key: a 401 with no sign-in metadata anywhere.
      res.writeHead(now === 'down' ? 503 : seen.path === '/mcp' ? 401 : 404, json)
      res.end('{"error":"no"}')
      return
    }
    void held.then(() => answerSignIn(seen, res))
  })
  const answerSignIn = (seen: Seen, res: ServerResponse) => {
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(body))
    }
    if (seen.path === '/.well-known/oauth-protected-resource/mcp') {
      answer(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    } else if (seen.path === '/.well-known/oauth-authorization-server') {
      answer(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256']
      })
    } else {
      answer(
        mcpStatus,
        { error: 'unauthorized' },
        mcpStatus === 401
          ? {
              'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`
            }
          : {}
      )
    }
  }
  base = new URL(server.url).origin
  return server
}

/** The list once its servers have answered: a problems check waits for them, a list doesn't. */
async function probedList(folder: string) {
  await botToolProblems(home(folder))
  return (await listBotTools(home(folder))).own
}

function releasable(): { held: Promise<void>; release: () => void } {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  return { held, release }
}

/** A server that takes only its key, in X-Api-Key. */
function keyServer(key: string): Promise<{ url: string; seen: Seen[] }> {
  return upstream((seen, res) => {
    if (seen.path === '/mcp' && seen.headers['x-api-key'] === key) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"keyed"}}}')
      return
    }
    res.writeHead(seen.path === '/mcp' ? 401 : 404, { 'content-type': 'application/json' })
    res.end('{"error":"no"}')
  })
}

async function callThroughRelay(folder: string, credentialId: string) {
  const { origin, token } = await relay.grant('agent-1', { bot: folder })
  return call(`${origin}/bot-tools/${credentialId}/mcp`, {
    headers: { ...json, authorization: `Bearer ${token}` },
    body: INITIALIZE
  })
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('lost-login-store-'))
  installFakeSealingStore()
  relay = new BotToolRelay((url, init) => fetch(url, init))
})

afterEach(async () => {
  await settleBotToolRevocations()
  relay.close()
  closeUpstreams()
  setBotToolOAuthDeps({})
  _resetLostBotToolLoginsForTests()
  _resetSecretStoreForTests()
  useBotToolCredentialsRoot(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('a missing saved login at a server with sign-in reads as a lost sign-in, which signing in replaces', async () => {
  const app = await signInServer()
  const folder = tempDir('lost-login-home-')
  // The tools file names a credential the store has no entry for (a deleted or older-layout file).
  writeToolsFile(folder, { 'cred-lost-0001': app.url })

  expect(await botToolProblems(home(folder))).toEqual({ 'tool-0': { kind: 'sign-in' } })
  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, signIn: { state: 'lost' } }
  ])
  // An agent calling it is told why, not that the endpoint doesn't exist.
  const answer = await callThroughRelay(folder, 'cred-lost-0001')
  expect(answer.status).toBe(200)
  expect(JSON.parse(answer.body)).toEqual({
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32000, message: BOT_TOOL_LOST_LOGIN }
  })

  await expect(ownedSignInKey(folder, 'tool-0', {})).resolves.toEqual({
    folder,
    credentialId: 'cred-lost-0001'
  })
  expect(readBotToolOAuth(folder, 'cred-lost-0001')).toMatchObject({ url: app.url, grant: 0 })
  expect((await listBotTools(home(folder))).own[0]!.signIn).toEqual({ state: 'signed-out' })
})

it("lists at once while a lost login's server is silent, and its clients read again once it answers", async () => {
  const { held, release } = releasable()
  const app = await signInServer(401, held)
  const folder = tempDir('lost-login-silent-')
  writeToolsFile(folder, { 'cred-lost-0003': app.url })
  const changed: string[] = []
  const stop = onBotToolSignInChanged((at) => changed.push(at))

  const started = performance.now()
  const first = (await listBotTools(home(folder))).own
  const second = (await listBotTools(home(folder))).own
  expect(performance.now() - started).toBeLessThan(1_000)
  expect(first).toEqual([{ name: 'tool-0', detail: app.url, remote: false }])
  expect(second).toEqual(first)

  release()
  await expect.poll(() => changed).toEqual([resolve(folder)])
  stop()
  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, signIn: { state: 'lost' } }
  ])
  // Two lists shared one probe.
  expect(app.seen.filter((entry) => entry.path === '/mcp')).toHaveLength(1)
})

it('a cancelled problems check stops at once without stopping the probe another check shares', async () => {
  const { held, release } = releasable()
  const app = await signInServer(401, held)
  const folder = tempDir('lost-login-cancel-')
  writeToolsFile(folder, { 'cred-lost-0004': app.url })

  const cancelled = new AbortController()
  const leaving = botToolProblems(home(folder), { signal: cancelled.signal })
  const staying = botToolProblems(home(folder))
  await expect.poll(() => app.seen.length).toBe(1)
  const abortedAt = performance.now()
  cancelled.abort()
  await expect(leaving).rejects.toThrow()
  expect(performance.now() - abortedAt).toBeLessThan(500)

  release()
  expect(await staying).toEqual({ 'tool-0': { kind: 'sign-in' } })
  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, signIn: { state: 'lost' } }
  ])
  expect(app.seen.filter((entry) => entry.path === '/mcp')).toHaveLength(1)
})

it('a probe queued behind four busy ones still gives up its deadline after it was asked for', async () => {
  _setLostBotToolLoginProbeDeadlineForTests(400)
  const silent = await Promise.all(
    Array.from({ length: 5 }, () => signInServer(401, undefined, () => 'silent'))
  )
  const folder = tempDir('lost-login-queued-')
  writeToolsFile(
    folder,
    Object.fromEntries(silent.map((server, i) => [`cred-queued-${i}`, server.url]))
  )

  const started = performance.now()
  await botToolProblems(home(folder))
  // The fifth waits for a slot; counted from the ask it gives up at 400 ms, not 800.
  expect(performance.now() - started).toBeLessThan(700)
})

it('a settled "server can\'t say" stays shown while the next probe runs, not the answer before it', async () => {
  let mode: ServerMode = 'sign-in'
  let clock = 1_000_000
  setBotToolOAuthDeps({ now: () => clock })
  const app = await signInServer(401, undefined, () => mode)
  const folder = tempDir('lost-login-null-')
  writeToolsFile(folder, { 'cred-null-0001': app.url })

  expect(await probedList(folder)).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, signIn: { state: 'lost' } }
  ])
  mode = 'down'
  clock += 10 * 60_000 + 1
  expect(await probedList(folder)).toEqual([{ name: 'tool-0', detail: app.url, remote: false }])
  // Its failure kept 30 s; the next probe hangs, and the list shows the last answer meanwhile.
  mode = 'silent'
  clock += 31_000
  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false }
  ])
})

it('a refreshed answer re-reads every folder that listed it, including one that read it settled', async () => {
  let mode: ServerMode = 'sign-in'
  let clock = 1_000_000
  setBotToolOAuthDeps({ now: () => clock })
  const app = await signInServer(401, undefined, () => mode)
  const first = tempDir('lost-login-first-')
  const second = tempDir('lost-login-second-')
  writeToolsFile(first, { 'cred-shared-001': app.url })
  writeToolsFile(second, { 'cred-shared-002': app.url })

  expect((await probedList(first))[0]!.signIn).toEqual({ state: 'lost' })
  // Read after the answer settled.
  expect((await listBotTools(home(second))).own[0]!.signIn).toEqual({ state: 'lost' })
  const changed: string[] = []
  const stop = onBotToolSignInChanged((at) => changed.push(at))

  // Only the first folder's list starts the refresh, and the server now takes a key.
  mode = 'key'
  clock += 10 * 60_000 + 1
  await probedList(first)
  await expect
    .poll(() => [...new Set(changed)].sort())
    .toEqual([resolve(first), resolve(second)].sort())
  stop()
  expect((await listBotTools(home(second))).own[0]).toMatchObject({ keyMissing: true })
})

it('an unreadable saved key at a key-only server asks for the key, and saving it makes the tool work', async () => {
  const app = await keyServer('fresh-key')
  const folder = tempDir('lost-login-home-')
  changeBotToolCredentials(
    folder,
    new Map([['cred-lost-0002', { url: app.url, headers: { 'X-Api-Key': 'old-key' } }]])
  )
  writeToolsFile(folder, { 'cred-lost-0002': app.url })
  // Sealed under another keychain: stored, but it doesn't open here.
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: () => 'not this keychain',
    describeProtectionGap: () => null
  })

  expect(await probedList(folder)).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, keyMissing: true }
  ])
  expect(await botToolProblems(home(folder))).toEqual({
    'tool-0': { kind: 'failed', reason: 'lost-login', detail: BOT_TOOL_LOST_LOGIN }
  })
  expect(JSON.parse((await callThroughRelay(folder, 'cred-lost-0002')).body)).toMatchObject({
    error: { message: BOT_TOOL_LOST_LOGIN }
  })

  installFakeSealingStore()
  // Enter key → Save: the Edit save with the tool's address and the new header.
  const { version } = await readBotToolDetails(folder, 'tool-0')
  await updateBotTool(home(folder), 'tool-0', version, {
    name: 'tool-0',
    url: app.url,
    transport: 'http',
    headers: [{ key: 'X-Api-Key', value: 'fresh-key' }]
  })

  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false }
  ])
  const answer = await callThroughRelay(folder, 'cred-lost-0002')
  expect(answer.status).toBe(200)
  expect(JSON.parse(answer.body)).toMatchObject({ result: { serverInfo: { name: 'keyed' } } })
})

it('leaves tools with a working key or no saved login as they were, without asking their servers', async () => {
  const app = await keyServer('k')
  const folder = tempDir('lost-login-home-')
  changeBotToolCredentials(
    folder,
    new Map([['cred-works-001', { url: app.url, headers: { 'X-Api-Key': 'k' } }]])
  )
  mkdirSync(dirname(botToolsPath(folder)), { recursive: true })
  writeFileSync(
    botToolsPath(folder),
    JSON.stringify({
      servers: [
        { name: 'keyed', url: app.url, credential: 'cred-works-001' },
        { name: 'open', url: app.url }
      ]
    })
  )

  expect(JSON.stringify((await listBotTools(home(folder))).own)).toBe(
    JSON.stringify([
      { name: 'keyed', detail: app.url, remote: false },
      { name: 'open', detail: app.url, remote: true }
    ])
  )
  expect(await botToolProblems(home(folder))).toEqual({})
  expect(app.seen).toEqual([])
  // A working saved key still relays cleanly; an id the tools file doesn't name is still 404.
  const working = await callThroughRelay(folder, 'cred-works-001')
  expect(working.status).toBe(200)
  expect(JSON.parse(working.body)).toEqual({
    jsonrpc: '2.0',
    id: 1,
    result: { serverInfo: { name: 'keyed' } }
  })
  const unknown = await callThroughRelay(folder, 'cred-other-001')
  expect(unknown.status).toBe(404)
  expect(JSON.parse(unknown.body)).toEqual({ error: 'This bot has no such tool.' })
})

it('adopting a lost sign-in preserves sibling unreadable envelopes and older-layout entries', async () => {
  const app = await signInServer()
  const otherFolder = tempDir('lost-login-other-')
  changeBotToolCredentials(
    otherFolder,
    new Map([['cred-sibling-01', { url: app.url, headers: { 'X-Api-Key': 'secret' } }]])
  )
  const siblingEnvelope: string = JSON.parse(
    readFileSync(botToolCredentialsPath(otherFolder), 'utf8')
  ).credentials['cred-sibling-01']

  const folder = tempDir('lost-login-preserve-')
  const olderLayout = {
    credentials: { 'cred-v1-00001': { kind: 'headers', url: app.url, headers: { k: 'sealed:a' } } }
  }
  writeFileSync(
    botToolCredentialsPath(folder),
    JSON.stringify({
      version: 2,
      credentials: { 'cred-sibling-01': siblingEnvelope },
      olderLayout
    })
  )
  writeToolsFile(folder, { 'cred-lost-0001': app.url })

  await expect(ownedSignInKey(folder, 'tool-0', {})).resolves.toEqual({
    folder,
    credentialId: 'cred-lost-0001'
  })
  expect(readBotToolOAuth(folder, 'cred-lost-0001')).toMatchObject({ url: app.url, grant: 0 })
  const onDisk = JSON.parse(readFileSync(botToolCredentialsPath(folder), 'utf8'))
  expect(onDisk.credentials['cred-sibling-01']).toBe(siblingEnvelope)
  expect(onDisk.olderLayout).toEqual(olderLayout)
})

it('adopts a lost sign-in with the trust the tool holds at commit, not the one discovery started with', async () => {
  // The owner turns the private sign-in trust off while discovery is answering: adoption must
  // not resurrect it from the value it captured before the probe.
  const folder = tempDir('lost-login-trust-')
  let flipped = false
  let appUrl = ''
  const app = await signInServer(401, Promise.resolve(), () => {
    if (!flipped && appUrl) {
      flipped = true
      writeFileSync(
        botToolsPath(folder),
        JSON.stringify({
          servers: [{ name: 'tool-0', url: appUrl, credential: 'cred-lost-0003' }]
        })
      )
    }
    return 'sign-in'
  })
  appUrl = app.url
  mkdirSync(dirname(botToolsPath(folder)), { recursive: true })
  writeFileSync(
    botToolsPath(folder),
    JSON.stringify({
      servers: [
        { name: 'tool-0', url: app.url, credential: 'cred-lost-0003', allowPrivateAuthServer: true }
      ]
    })
  )

  await expect(ownedSignInKey(folder, 'tool-0', {})).resolves.toEqual({
    folder,
    credentialId: 'cred-lost-0003'
  })
  expect(flipped).toBe(true)
  expect(readBotToolOAuth(folder, 'cred-lost-0003')?.record).not.toHaveProperty(
    'allowPrivateAuthServer'
  )
})

const seedAdopted = (folder: string, credentialId: string, toolTrust: boolean) => {
  const url = 'https://mcp.example.com/mcp'
  mkdirSync(dirname(botToolsPath(folder)), { recursive: true })
  writeFileSync(
    botToolsPath(folder),
    JSON.stringify({
      servers: [
        {
          name: 'tool-0',
          url,
          credential: credentialId,
          ...(toolTrust ? { allowPrivateAuthServer: true } : {})
        }
      ]
    })
  )
  const committed = commitBotToolOAuth(folder, credentialId, () => ({
    url,
    grant: 0,
    record: { resource: url, allowPrivateAuthServer: true }
  }))
  expect(committed).toMatchObject({ grant: 0 })
  return { url, committed: committed! }
}

it('reconciles an adopted record whose tool lost trust while it published', async () => {
  const folder = tempDir('lost-login-reconcile-')
  const { url, committed } = seedAdopted(folder, 'cred-reconcile-1', false)

  await expect(
    reconcileAdoptedPrivateAuthTrust(folder, 'cred-reconcile-1', url, committed)
  ).resolves.toBe(true)

  expect(readBotToolOAuth(folder, 'cred-reconcile-1')?.record).not.toHaveProperty(
    'allowPrivateAuthServer'
  )
})

it('leaves an adopted record in step with its tool untouched', async () => {
  const folder = tempDir('lost-login-settled-')
  const { url, committed } = seedAdopted(folder, 'cred-reconcile-2', true)

  await expect(
    reconcileAdoptedPrivateAuthTrust(folder, 'cred-reconcile-2', url, committed)
  ).resolves.toBe(true)

  expect(readBotToolOAuth(folder, 'cred-reconcile-2')?.record).toMatchObject({
    allowPrivateAuthServer: true
  })
})

it('does not hand out a sign-in key whose record trusts more than its tool', async () => {
  const folder = tempDir('lost-login-fastpath-')
  seedAdopted(folder, 'cred-fastpath-01', false)

  await expect(ownedSignInKey(folder, 'tool-0')).resolves.toEqual({
    folder,
    credentialId: 'cred-fastpath-01'
  })

  expect(readBotToolOAuth(folder, 'cred-fastpath-01')?.record).not.toHaveProperty(
    'allowPrivateAuthServer'
  )
})

it('treats 403 and 400 refusals without OAuth metadata as key-only without altering default discovery', async () => {
  const refusing = (status: number) =>
    upstream((seen, res) => {
      res.writeHead(seen.path === '/mcp' ? status : 404, { 'content-type': 'application/json' })
      res.end('{"error":"missing key"}')
    })
  const forbidden = await refusing(403)
  const badRequest = await refusing(400)
  const folder = tempDir('lost-login-refused-')
  writeToolsFile(folder, { 'cred-403-0001': forbidden.url, 'cred-400-0001': badRequest.url })

  expect(await probedList(folder)).toEqual([
    { name: 'tool-0', detail: forbidden.url, remote: false, keyMissing: true },
    { name: 'tool-1', detail: badRequest.url, remote: false, keyMissing: true }
  ])
  expect(await discoverBotToolAuth(forbidden.url)).toEqual({ kind: 'unavailable' })
  expect(await discoverBotToolAuth(badRequest.url)).toEqual({ kind: 'unavailable' })
})

it('caches failed discovery across back-to-back list and problems checks, recovers after TTL, and catches throws', async () => {
  let failing = true
  const server = await upstream((seen, res) => {
    if (failing) {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end('{"error":"down"}')
      return
    }
    res.writeHead(seen.path === '/mcp' ? 401 : 404, { 'content-type': 'application/json' })
    res.end('{"error":"key"}')
  })
  let clock = 1_000_000
  setBotToolOAuthDeps({ now: () => clock })
  const folder = tempDir('lost-login-offline-')
  writeToolsFile(folder, { 'cred-down-0001': server.url })

  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: server.url, remote: false }
  ])
  expect(await botToolProblems(home(folder))).toEqual({
    'tool-0': { kind: 'failed', reason: 'lost-login', detail: BOT_TOOL_LOST_LOGIN }
  })
  // Back-to-back list + problems must share the cached failure, never double-probing a down server.
  expect(server.seen).toHaveLength(1)

  // After the failure cooldown expires and the server returns, the next list recovers.
  failing = false
  clock += 31_000
  expect(await probedList(folder)).toEqual([
    { name: 'tool-0', detail: server.url, remote: false, keyMissing: true }
  ])
  expect(server.seen.filter((entry) => entry.path === '/mcp')).toHaveLength(2)

  // A malformed address that throws synchronously inside discovery resolves to null without leaking.
  await expect(lostBotToolLoginFix('not-a-valid-url')).resolves.toBeNull()
})

it('adopts a lost sign-in on 403 and 400 servers that publish OAuth metadata', async () => {
  const forbidden = await signInServer(403)
  const badRequest = await signInServer(400)
  const folder = tempDir('lost-login-refused-oauth-')
  writeToolsFile(folder, { 'cred-403-oauth': forbidden.url, 'cred-400-oauth': badRequest.url })

  expect(await probedList(folder)).toEqual([
    { name: 'tool-0', detail: forbidden.url, remote: false, signIn: { state: 'lost' } },
    { name: 'tool-1', detail: badRequest.url, remote: false, signIn: { state: 'lost' } }
  ])
  await expect(ownedSignInKey(folder, 'tool-0', {})).resolves.toEqual({
    folder,
    credentialId: 'cred-403-oauth'
  })
  await expect(ownedSignInKey(folder, 'tool-1', {})).resolves.toEqual({
    folder,
    credentialId: 'cred-400-oauth'
  })
  expect(readBotToolOAuth(folder, 'cred-403-oauth')).toMatchObject({ url: forbidden.url, grant: 0 })
  expect(readBotToolOAuth(folder, 'cred-400-oauth')).toMatchObject({
    url: badRequest.url,
    grant: 0
  })
})

it('serializes overlapping transaction-wrapped adoptions and preserves every entry on disk', async () => {
  const app = await signInServer()
  const folder = tempDir('lost-login-overlap-tx-')
  writeToolsFile(folder, { 'cred-lost-a001': app.url, 'cred-lost-b002': app.url })

  const [first, second] = await Promise.all([
    ownedSignInKey(folder, 'tool-0', {}),
    ownedSignInKey(folder, 'tool-1', {})
  ])
  expect(first).toEqual({ folder, credentialId: 'cred-lost-a001' })
  expect(second).toEqual({ folder, credentialId: 'cred-lost-b002' })
  expect(readBotToolOAuth(folder, 'cred-lost-a001')).toMatchObject({ url: app.url, grant: 0 })
  expect(readBotToolOAuth(folder, 'cred-lost-b002')).toMatchObject({ url: app.url, grant: 0 })
})

it('never silently loses updates on overlapping direct async commits or external CAS races', async () => {
  const urlA = 'https://mcp.alpha.example/mcp'
  const urlB = 'https://mcp.beta.example/mcp'

  // Direct overlapping commits share file order: every reported commit must survive on disk
  // (either one wins CAS and the other returns undefined, or the second read after the first
  // published and both survive).
  for (let trial = 0; trial < 5; trial += 1) {
    const folder = tempDir(`lost-login-cas-overlap-${trial}-`)
    const [a, b] = await Promise.all([
      commitBotToolOAuthAsync(folder, 'cred-a', () => ({
        url: urlA,
        grant: 0,
        record: { resource: urlA }
      })),
      commitBotToolOAuthAsync(folder, 'cred-b', () => ({
        url: urlB,
        grant: 0,
        record: { resource: urlB }
      }))
    ])
    expect(Boolean(a) || Boolean(b)).toBe(true)
    if (a) {
      expect(readBotToolOAuth(folder, 'cred-a')).toMatchObject({ url: urlA, grant: 0 })
    } else {
      expect(readBotToolOAuth(folder, 'cred-a')).toBeNull()
    }
    if (b) {
      expect(readBotToolOAuth(folder, 'cred-b')).toMatchObject({ url: urlB, grant: 0 })
    } else {
      expect(readBotToolOAuth(folder, 'cred-b')).toBeNull()
    }
  }

  // An external write landing between read and publish causes CAS to refuse instead of clobbering it.
  const folder = tempDir('lost-login-cas-external-')
  const raced = await commitBotToolOAuthAsync(folder, 'cred-a', () => {
    changeBotToolCredentials(
      folder,
      new Map([['cred-ext', { url: urlB, headers: { 'X-Api-Key': 'keep' } }]])
    )
    return { url: urlA, grant: 0, record: { resource: urlA } }
  })
  expect(raced).toBeUndefined()
  expect(readBotToolOAuth(folder, 'cred-a')).toBeNull()
  expect(readBotToolCredential(folder, 'cred-ext')).toEqual({
    url: urlB,
    headers: { 'X-Api-Key': 'keep' }
  })
})

it('orders forgetBotToolCredentialsAsync after an in-flight async commit so deleted credentials cannot resurrect', async () => {
  const url = 'https://mcp.alpha.example/mcp'
  const folder = tempDir('lost-login-forget-race-')
  const adopting = botToolCredentialsTransaction(folder, () =>
    commitBotToolOAuthAsync(folder, 'cred-a', () => ({
      url,
      grant: 0,
      record: { resource: url }
    }))
  )
  const dropped = await forgetBotToolCredentialsAsync(folder)
  await adopting

  expect(existsSync(botToolCredentialsPath(folder))).toBe(false)
  expect(readBotToolOAuth(folder, 'cred-a')).toBeNull()
  expect(dropped).toEqual([expect.objectContaining({ url, grant: 0 })])
})

it('preserves Codex stdio name-collision problem over lost-login recovery', async () => {
  const app = await signInServer()
  const folder = tempDir('lost-login-codex-home-')
  const codexHome = tempDir('lost-login-codex-account-')
  writeFileSync(join(codexHome, 'config.toml'), '[mcp_servers.tool-0]\ncommand = "npx"\n')
  writeToolsFile(folder, { 'cred-taken-001': app.url, 'cred-lost-002': app.url })

  const problems = await botToolProblems({
    botId: 'agent-1',
    folder,
    signInFolder: join(folder, 'sign-in'),
    otherBotFolders: [],
    agent: 'codex',
    command: 'codex',
    prefixArgs: [],
    env: {},
    accountHome: codexHome
  })

  expect(problems).toEqual({
    'tool-0': {
      kind: 'failed',
      detail: botFailureEnglish(botFailure('toolNameTakenByCodexStdio', { name: 'tool-0' }))
    },
    'tool-1': { kind: 'sign-in' }
  })
})

it('answers a lost host-scoped credential through the relay with JSON-RPC unavailable instead of 404', async () => {
  const app = await signInServer()
  const folder = tempDir('lost-login-host-relay-')
  writeToolsFile(folder, { 'cred-lost-0001': app.url })

  const { origin, token } = await relay.grant('agent-1', { host: folder })
  const answer = await call(`${origin}/mcp-servers/cred-lost-0001/mcp`, {
    headers: { ...json, authorization: `Bearer ${token}` },
    body: INITIALIZE
  })

  expect(answer.status).toBe(200)
  expect(JSON.parse(answer.body)).toMatchObject({
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32000 }
  })
})
