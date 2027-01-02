import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests } from '#shared/secure-storage/secret-store'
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
import { installFakeSealingStore, writeToolsFile } from '../tool-relay/bot-tool-relay.test-fixtures'
import { mcpServerSignInKey } from '../../mcp-servers/mcp-host-list-sign-in'
import { listMcpServers } from '../../mcp-servers/mcp-host-list'
import { _resetLostBotToolLoginsForTests } from './bot-tool-lost-login'
import { FakeApp } from './bot-tool-oauth-fake-app.test-support'
import { setBotToolOAuthDeps } from './bot-tool-oauth'
import { settleBotToolRevocations } from './bot-tool-oauth-revoke'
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

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('lost-login-store-'))
  installFakeSealingStore()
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
  const key = await ownedSignInKey(folder, 'tool-0', {})
  const view = await startBotToolSignInAttempt('me', key!, 'paste')
  if (view.state !== 'waiting') {
    throw new Error(`The sign-in did not start: ${view.state}`)
  }
  const { authorizationUrl } = view
  const query = new URLSearchParams({
    code: app.approve(authorizationUrl),
    state: new URL(authorizationUrl).searchParams.get('state')!,
    iss: app.base
  })
  const finished = await finishBotToolSignInAttempt('me', view.flowId, query.toString())
  expect(finished.state).toBe('done')
  expect(readBotToolOAuth(folder, 'cred-lost-0001')?.record.tokens?.access_token).toBe('access-1')
  const onDisk = JSON.parse(bytes())
  expect(onDisk.credentials['cred-sibling-01']).toBe(credentials['cred-sibling-01'])
  expect(onDisk.olderLayout).toEqual(olderLayout)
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
