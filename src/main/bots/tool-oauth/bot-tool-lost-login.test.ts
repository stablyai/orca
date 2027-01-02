import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  botToolCredentialsTransaction,
  changeBotToolCredentials,
  commitBotToolOAuth,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../tools/bot-tool-credentials'
import { forgetBotToolCredentialsAsync } from '../tools/bot-tool-credentials-async'
import { writeToolsFile } from '../tool-relay/bot-tool-relay.test-fixtures'
import { mcpServerSignInKey } from '../../mcp-servers/mcp-host-list-sign-in'
import { listMcpServers, readHostEntries } from '../../mcp-servers/mcp-host-list'
import { _resetLostBotToolLoginsForTests } from './bot-tool-lost-login'
import { FakeApp } from './bot-tool-oauth-fake-app.test-support'
import { setBotToolOAuthDeps } from './bot-tool-oauth'
import { settleBotToolRevocations } from './bot-tool-oauth-revoke'
import { beginBotToolSignIn } from './bot-tool-oauth-sign-in'
import { ownedSignInKey } from './bot-tool-owned-sign-in'
import {
  cancelBotToolSignInAttempt,
  finishBotToolSignInAttempt,
  startBotToolSignInAttempt
} from './bot-tool-sign-in-attempts'

const dirs: string[] = []
const apps: FakeApp[] = []

const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A key store that opens only what it sealed, as another Orca's key store doesn't open this one's. */
function useKeychain(name: string): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`${name}:${text}`),
    decryptString: (cipher) => {
      const text = cipher.toString()
      if (!text.startsWith(`${name}:`)) {
        throw new Error('sealed by another key store')
      }
      return text.slice(name.length + 1)
    },
    describeProtectionGap: () => null
  })
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('lost-login-store-'))
  useKeychain('here')
})

afterEach(async () => {
  await settleBotToolRevocations()
  for (const app of apps.splice(0)) {
    app.server.closeAllConnections()
    app.server.close()
  }
  setBotToolOAuthDeps({})
  _resetLostBotToolLoginsForTests()
  _resetSecretStoreForTests()
  useBotToolCredentialsRoot(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A tool and a sibling whose saved logins don't open here, beside an older-layout entry. */
async function folderWithLostLogin() {
  const app = new FakeApp()
  await app.start()
  apps.push(app)
  const elsewhere = tempDir('lost-login-elsewhere-')
  commitBotToolOAuth(elsewhere, 'cred-lost-0001', () => ({
    url: app.url,
    grant: 4,
    record: { resource: app.url }
  }))
  changeBotToolCredentials(
    elsewhere,
    new Map([['cred-sibling-01', { url: app.url, headers: { 'X-Api-Key': 'made-up' } }]])
  )
  const { credentials } = JSON.parse(readFileSync(botToolCredentialsPath(elsewhere), 'utf8'))
  const olderLayout = {
    credentials: { 'cred-v1-00001': { kind: 'headers', url: app.url, headers: { k: 'sealed:a' } } }
  }
  const folder = tempDir('lost-login-')
  const path = botToolCredentialsPath(folder)
  writeFileSync(path, JSON.stringify({ version: 2, credentials, olderLayout }))
  writeToolsFile(folder, { 'cred-lost-0001': app.url, 'cred-sibling-01': app.url })
  return { app, folder, credentials, olderLayout, bytes: () => readFileSync(path, 'utf8') }
}

const ID = 'cred-lost-0001'

async function startSignIn(folder: string) {
  const key = await ownedSignInKey(folder, 'tool-0', {})
  const view = await startBotToolSignInAttempt('me', key!, 'paste')
  if (view.state !== 'waiting') {
    throw new Error(`The sign-in did not start: ${view.state}`)
  }
  return view
}

/** What the browser returns with once its owner approves. */
const approved = (app: FakeApp, authorizationUrl: string) =>
  new URLSearchParams({
    code: app.approve(authorizationUrl),
    state: new URL(authorizationUrl).searchParams.get('state')!,
    iss: app.base
  })

async function finish(app: FakeApp, view: { flowId: string; authorizationUrl: string }) {
  const query = approved(app, view.authorizationUrl)
  const finished = await finishBotToolSignInAttempt('me', view.flowId, query.toString())
  await settleBotToolRevocations()
  return finished
}

/** Runs `work` while the app is issuing the tokens of the next sign-in. */
function duringExchange(app: FakeApp, work: () => void): void {
  app.tokenAnswer = async () => {
    work()
    return [200, { access_token: 'late-a', refresh_token: 'late-r', token_type: 'Bearer' }]
  }
}

it('keeps the saved login as it was when a new sign-in to its tool is given up', async () => {
  const { folder, bytes } = await folderWithLostLogin()
  const before = bytes()
  const key = await ownedSignInKey(folder, 'tool-0', {})
  const view = await startBotToolSignInAttempt('me', key!, 'paste')
  expect(view.state).toBe('waiting')
  expect(bytes()).toBe(before)
  expect(cancelBotToolSignInAttempt('me', view.flowId).state).toBe('failed')
  expect(bytes()).toBe(before)
})

it('keeps the saved login as it was when a new sign-in to its MCP server is given up', async () => {
  const { folder, bytes } = await folderWithLostLogin()
  const [server] = await listMcpServers(folder)
  const before = bytes()
  const key = await mcpServerSignInKey(server!.id, folder, {})
  const view = await startBotToolSignInAttempt('me', key!, 'paste')
  expect(view.state).toBe('waiting')
  expect(bytes()).toBe(before)
  expect(cancelBotToolSignInAttempt('me', view.flowId).state).toBe('failed')
  expect(bytes()).toBe(before)
})

it('replaces only its own saved login once the new sign-in is done', async () => {
  const { app, folder, credentials, olderLayout, bytes } = await folderWithLostLogin()
  const finished = await finish(app, await startSignIn(folder))
  expect(finished.state).toBe('done')
  expect(readBotToolOAuth(folder, 'cred-lost-0001')?.record.tokens?.access_token).toBe('access-1')
  const onDisk = JSON.parse(bytes())
  expect(onDisk.credentials['cred-sibling-01']).toBe(credentials['cred-sibling-01'])
  expect(onDisk.olderLayout).toEqual(olderLayout)
})

it.each(['missing', 'unreadable'])(
  'keeps the login another Orca with its own key store finished first, over a %s one',
  async (lost) => {
    const { app, folder, bytes } = await folderWithLostLogin()
    if (lost === 'missing') {
      rmSync(botToolCredentialsPath(folder))
    }
    const begin = async () =>
      beginBotToolSignIn((await ownedSignInKey(folder, 'tool-0', {}))!, {
        redirectUri: 'http://127.0.0.1:50000/callback'
      })
    const first = await begin()
    useKeychain('there')
    const second = await begin()
    await second.completeFromCallback(approved(app, second.authorizationUrl))
    const newer = bytes()
    useKeychain('here')
    await expect(
      first.completeFromCallback(approved(app, first.authorizationUrl))
    ).rejects.toMatchObject({ code: 'superseded' })
    await settleBotToolRevocations()
    expect(bytes()).toBe(newer)
    expect([...app.revokedTokens]).toEqual(['refresh-2', 'access-2'])
    useKeychain('there')
    expect(readBotToolOAuth(folder, ID)?.record.tokens?.access_token).toBe('access-1')
  }
)

it('keeps a saved login that opens again by the time the new sign-in is done', async () => {
  const { app, folder, bytes } = await folderWithLostLogin()
  rmSync(botToolCredentialsPath(folder))
  commitBotToolOAuth(folder, ID, () => ({
    url: app.url,
    grant: 4,
    record: { resource: app.url }
  }))
  const before = bytes()
  useKeychain('there')
  const view = await startSignIn(folder)
  useKeychain('here')
  await expect(finish(app, view)).resolves.toMatchObject({ state: 'failed', code: 'superseded' })
  expect(bytes()).toBe(before)
})

it.each(['removed', 'moved'])('signs in no tool %s while its tokens are issued', async (how) => {
  const { app, folder, bytes } = await folderWithLostLogin()
  const before = bytes()
  const view = await startSignIn(folder)
  duringExchange(app, () =>
    writeToolsFile(folder, how === 'moved' ? { [ID]: `${app.base}/other` } : {})
  )
  await expect(finish(app, view)).resolves.toMatchObject({ state: 'failed', code: 'superseded' })
  expect(bytes()).toBe(before)
  expect([...app.revokedTokens]).toEqual(['late-r', 'late-a'])
})

it('keeps a key saved while its tokens are issued, and ends those tokens', async () => {
  const { app, folder } = await folderWithLostLogin()
  const saved = { url: app.url, headers: { 'X-Api-Key': 'new' } }
  const view = await startSignIn(folder)
  duringExchange(app, () => changeBotToolCredentials(folder, new Map([[ID, saved]])))
  await expect(finish(app, view)).resolves.toMatchObject({ state: 'failed', code: 'superseded' })
  expect(readBotToolCredential(folder, ID)).toEqual(saved)
  expect([...app.revokedTokens]).toEqual(['late-r', 'late-a'])
})

it.each(['a key saved', 'a removal'])('ends the open sign-in on %s', async (how) => {
  const { app, folder } = await folderWithLostLogin()
  const view = await startSignIn(folder)
  if (how === 'a removal') {
    changeBotToolCredentials(folder, new Map(), new Set([ID]))
  } else {
    changeBotToolCredentials(folder, new Map([[ID, { url: app.url, headers: { k: 'new' } }]]))
  }
  await expect(finish(app, view)).rejects.toMatchObject({ code: 'no-tool' })
  expect(app.hitsTo('/token')).toEqual([])
})

const startingKey = {
  'bot tool': (folder: string) => ownedSignInKey(folder, 'tool-0', {}),
  'MCP server': async (folder: string) => {
    const [entry] = (await readHostEntries(folder)).entries
    return mcpServerSignInKey(entry!.id, folder, {})
  }
}
const KINDS = ['bot tool', 'MCP server'] as const

/** Runs `work` once, before the app's next answer reaches the sign-in asking it. */
function duringDiscovery(work: () => Promise<unknown>): void {
  let pending: typeof work | null = work
  setBotToolOAuthDeps({
    fetch: async (input, init) => {
      const run = pending
      pending = null
      await run?.()
      return fetch(input, init)
    }
  })
}

it.each(
  KINDS.flatMap((kind) => [
    { kind, how: 'removed', left: null },
    { kind, how: 'moved', left: '/other' }
  ])
)('opens no sign-in to the $kind $how while its app is asked', async ({ kind, left }) => {
  const { app, folder, bytes } = await folderWithLostLogin()
  const before = bytes()
  duringDiscovery(async () => writeToolsFile(folder, left ? { [ID]: `${app.base}${left}` } : {}))
  await expect(startingKey[kind](folder)).resolves.toBeNull()
  expect(bytes()).toBe(before)
  expect(app.hitsTo('/token')).toEqual([])
})

it.each(KINDS)('keeps a newer login to the %s finished while its app is asked', async (kind) => {
  const { app, folder, bytes } = await folderWithLostLogin()
  let newer = ''
  duringDiscovery(async () => {
    await finish(app, await startSignIn(folder))
    newer = bytes()
  })
  await expect(startingKey[kind](folder)).resolves.toBeNull()
  expect(newer).not.toBe('')
  expect(bytes()).toBe(newer)
  expect(readBotToolOAuth(folder, ID)?.grant).toBe(1)
  expect(app.hitsTo('/register')).toHaveLength(1)
})

it('keeps a newer login that opens here, finished after an older sign-in began', async () => {
  const { app, folder, bytes } = await folderWithLostLogin()
  const key = (await ownedSignInKey(folder, 'tool-0', {}))!
  const begin = () => beginBotToolSignIn(key, { redirectUri: 'http://127.0.0.1:50000/callback' })
  const older = await begin()
  const newest = await begin()
  await newest.completeFromCallback(approved(app, newest.authorizationUrl))
  const newer = bytes()
  await expect(
    older.completeFromCallback(approved(app, older.authorizationUrl))
  ).rejects.toMatchObject({ code: 'superseded' })
  await expect(startBotToolSignInAttempt('me', key, 'paste')).rejects.toMatchObject({
    code: 'superseded'
  })
  expect(bytes()).toBe(newer)
  expect(readBotToolOAuth(folder, ID)?.grant).toBe(1)
  expect(app.hitsTo('/register')).toHaveLength(2)
})

it('opens no sign-in over a login in a form this version can’t read', async () => {
  const { app, folder } = await folderWithLostLogin()
  const path = botToolCredentialsPath(folder)
  writeFileSync(path, JSON.stringify({ version: 2, credentials: { [ID]: { newer: true } } }))
  const [server] = await listMcpServers(folder)
  await expect(ownedSignInKey(folder, 'tool-0', {})).resolves.toBeNull()
  await expect(mcpServerSignInKey(server!.id, folder, {})).resolves.toBeNull()
  expect(app.hitsTo('/register')).toEqual([])
})

it('never overwrites what another Orca saved while a sign-in was being stored', () => {
  const url = 'https://mcp.alpha.example/mcp'
  const folder = tempDir('lost-login-outside-write-')
  const raced = commitBotToolOAuth(folder, 'cred-a', () => {
    changeBotToolCredentials(
      folder,
      new Map([['cred-ext', { url, headers: { 'X-Api-Key': 'keep' } }]])
    )
    return { url, grant: 0, record: { resource: url } }
  })
  expect(raced).toBeUndefined()
  expect(readBotToolOAuth(folder, 'cred-a')).toBeNull()
  expect(readBotToolCredential(folder, 'cred-ext')).toEqual({
    url,
    headers: { 'X-Api-Key': 'keep' }
  })
})

it('orders forgetBotToolCredentialsAsync after an in-flight commit so deleted credentials cannot resurrect', async () => {
  const url = 'https://mcp.alpha.example/mcp'
  const folder = tempDir('lost-login-forget-race-')
  const committing = botToolCredentialsTransaction(folder, () =>
    commitBotToolOAuth(folder, 'cred-a', () => ({
      url,
      grant: 0,
      record: { resource: url }
    }))
  )
  const dropped = await forgetBotToolCredentialsAsync(folder)
  await committing

  expect(existsSync(botToolCredentialsPath(folder))).toBe(false)
  expect(readBotToolOAuth(folder, 'cred-a')).toBeNull()
  expect(dropped).toEqual([expect.objectContaining({ url, grant: 0 })])
})
