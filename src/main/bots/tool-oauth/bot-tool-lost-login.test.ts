import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  changeBotToolCredentials,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bot-tool-credentials'
import { readBotToolDetails } from '../bot-tool-details'
import { botToolsPath } from '../bot-tools-path'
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
import { _resetLostBotToolLoginsForTests, BOT_TOOL_LOST_LOGIN } from './bot-tool-lost-login'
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

/** A server that is its own authorization server, as Context7 is. */
async function signInServer(): Promise<{ url: string; seen: Seen[] }> {
  let base = ''
  const server = await upstream((seen, res) => {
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
        401,
        { error: 'unauthorized' },
        {
          'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`
        }
      )
    }
  })
  base = new URL(server.url).origin
  return server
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

  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, signIn: { state: 'lost' } }
  ])
  expect(await botToolProblems(home(folder))).toEqual({ 'tool-0': { kind: 'sign-in' } })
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

  expect((await listBotTools(home(folder))).own).toEqual([
    { name: 'tool-0', detail: app.url, remote: false, keyMissing: true }
  ])
  expect(await botToolProblems(home(folder))).toEqual({
    'tool-0': { kind: 'failed', detail: BOT_TOOL_LOST_LOGIN }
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
  // An id the tools file doesn't name is still no such tool.
  expect((await callThroughRelay(folder, 'cred-other-001')).status).toBe(404)
})
