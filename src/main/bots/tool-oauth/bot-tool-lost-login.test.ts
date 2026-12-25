import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests } from '../../../shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  botToolCredentialsTransaction,
  changeBotToolCredentials,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../tools/bot-tool-credentials'
import {
  commitBotToolOAuthAsync,
  forgetBotToolCredentialsAsync
} from '../tools/bot-tool-credentials-async'
import { BotToolRelay } from '../tool-relay/bot-tool-relay'
import {
  closeUpstreams,
  installFakeSealingStore,
  json,
  upstream,
  writeToolsFile,
  type Seen
} from '../tool-relay/bot-tool-relay.test-fixtures'
import { _resetLostBotToolLoginsForTests } from './bot-tool-lost-login'
import { setBotToolOAuthDeps } from './bot-tool-oauth'
import { settleBotToolRevocations } from './bot-tool-oauth-revoke'
import { ownedSignInKey } from './bot-tool-owned-sign-in'

const dirs: string[] = []
let relay: BotToolRelay

const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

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
