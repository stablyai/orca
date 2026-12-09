import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bots/bot-tool-credentials'
import { botToolsPath, changeBotToolServers } from '../bots/bot-tools-file'
import {
  _resetLostBotToolLoginsForTests,
  lostBotToolLoginFix
} from '../bots/tool-oauth/bot-tool-lost-login'
import { listMcpServers, mcpServerDetails, readMcpHostList, updateMcpServer } from './mcp-host-list'
import { addMcpServers } from './mcp-host-list-add'
import { mcpServerSignInKey, signOutMcpServer } from './mcp-host-list-sign-in'

const dirs: string[] = []
const servers: Server[] = []

const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const installSealingKey = (tag: string): void => {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`${tag}(${text})`, 'utf8'),
    decryptString: (cipher) => {
      const raw = cipher.toString('utf8')
      if (!raw.startsWith(`${tag}(`) || !raw.endsWith(')')) {
        throw new Error('wrong key')
      }
      return raw.slice(tag.length + 1, -1)
    },
    describeProtectionGap: () => null
  })
}

async function startServer(
  handler: (path: string) => { status: number; headers?: Record<string, string>; body: string }
): Promise<string> {
  const server = createServer((req, res) => {
    req.resume()
    const reply = handler(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
    res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
    res.end(reply.body)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}/mcp`
}

async function startOAuthServer(): Promise<string> {
  let base = ''
  const url = await startServer((path) => {
    if (path === '/.well-known/oauth-protected-resource/mcp') {
      return {
        status: 200,
        body: JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base] })
      }
    }
    if (path === '/.well-known/oauth-authorization-server') {
      return {
        status: 200,
        body: JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256']
        })
      }
    }
    return {
      status: 401,
      headers: {
        'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`
      },
      body: '{"error":"unauthorized"}'
    }
  })
  base = new URL(url).origin
  return url
}

beforeEach(() => {
  _resetLostBotToolLoginsForTests()
  useBotToolCredentialsRoot(tempDir('mcp-host-lost-creds-'))
  installSealingKey('key-a')
})

afterEach(async () => {
  _resetLostBotToolLoginsForTests()
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  )
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('host MCP lost and unreadable credentials', () => {
  it('marks an unreadable key-only HTTP server as keyMissing, rejects signIn, and recovers on update', async () => {
    const url = await startServer((path) => ({
      status: path === '/mcp' ? 401 : 404,
      body: '{"error":"unauthorized"}'
    }))
    const folder = tempDir('mcp-host-lost-key-')
    const [added] = await addMcpServers(
      [{ name: 'keyed', url, transport: 'http', headers: { 'X-Api-Key': 'old-key' } }],
      { nameGiven: true },
      folder
    )

    installSealingKey('key-b')
    const rawBefore = readFileSync(botToolCredentialsPath(folder), 'utf8')
    await listMcpServers(folder)
    await expect(lostBotToolLoginFix(url)).resolves.toBe('key')

    const listed = await listMcpServers(folder)
    expect(listed).toEqual([expect.objectContaining({ id: added.id, keyMissing: true })])
    // Older clients that don't read keyMissing still get the unreadable entry to re-enter.
    expect(listed[0]?.signIn).toEqual({ state: 'lost', unreadable: true })
    expect((await readMcpHostList(folder)).servers[0]?.keyMissing).toBe(true)

    await expect(mcpServerSignInKey(added.id, folder, {})).rejects.toMatchObject({
      code: 'unsupported'
    })
    expect(readFileSync(botToolCredentialsPath(folder), 'utf8')).toBe(rawBefore)

    const { version } = await mcpServerDetails(added.id, folder)
    const updated = await updateMcpServer(
      added.id,
      version,
      {
        name: 'keyed',
        url,
        transport: 'http',
        headers: [{ key: 'X-Api-Key', value: 'fresh-key' }]
      },
      {},
      folder
    )
    expect(updated.keyMissing).toBeUndefined()
    expect(updated.signIn).toBeUndefined()
    const [recovered] = await listMcpServers(folder)
    expect(recovered?.keyMissing).toBeUndefined()
    const [storedEntry] = JSON.parse(readFileSync(botToolsPath(folder), 'utf8')).servers
    expect(readBotToolCredential(folder, storedEntry.credential)?.headers).toEqual({
      'X-Api-Key': 'fresh-key'
    })
  })

  it('marks an unreadable plain-HTTP non-loopback server as keyMissing on the first list without waiting on a probe', async () => {
    const url = 'http://ai-memory:49374/mcp'
    const folder = tempDir('mcp-host-lost-http-')
    const [added] = await addMcpServers(
      [{ name: 'ai-memory', url, transport: 'http', headers: { Authorization: 'Bearer secret' } }],
      { nameGiven: true },
      folder
    )
    installSealingKey('key-b')

    const entry = (await listMcpServers(folder)).find((s) => s.id === added.id)
    expect(entry?.keyMissing).toBe(true)
    expect(entry?.signIn).toEqual({ state: 'lost', unreadable: true })
  })

  it('marks a missing key-only credential as keyMissing without signIn', async () => {
    const url = await startServer((path) => ({
      status: path === '/mcp' ? 401 : 404,
      body: '{"error":"unauthorized"}'
    }))
    const folder = tempDir('mcp-host-missing-key-')
    await changeBotToolServers(folder, () => [
      { name: 'keyed', url, credential: 'cred-missing-key-01' }
    ])

    await listMcpServers(folder)
    await expect(lostBotToolLoginFix(url)).resolves.toBe('key')

    const [entry] = await listMcpServers(folder)
    expect(entry?.keyMissing).toBe(true)
    expect(entry?.signIn).toBeUndefined()
  })

  it('keeps lost unreadable and missing OAuth servers as signIn lost and allows sign-in adoption and sign-out', async () => {
    const url = await startOAuthServer()
    const unreadableFolder = tempDir('mcp-host-unreadable-oauth-')
    const oauthId = newBotToolCredentialId()
    commitBotToolOAuth(unreadableFolder, oauthId, () => ({
      url,
      grant: 0,
      record: { resource: url }
    }))
    await changeBotToolServers(unreadableFolder, () => [
      { name: 'oauth-unreadable', url, credential: oauthId }
    ])
    installSealingKey('key-b')

    await listMcpServers(unreadableFolder)
    await expect(lostBotToolLoginFix(url)).resolves.toBe('sign-in')
    const [unreadableServer] = await listMcpServers(unreadableFolder)
    expect(unreadableServer?.keyMissing).toBeUndefined()
    expect(unreadableServer?.signIn).toEqual({ state: 'lost', unreadable: true })

    const signedOutUnreadable = await signOutMcpServer(unreadableServer!.id, unreadableFolder)
    expect(signedOutUnreadable.signIn).toEqual({ state: 'lost', unreadable: true })
    const adoptedUnreadable = await mcpServerSignInKey(unreadableServer!.id, unreadableFolder, {})
    expect(adoptedUnreadable).toEqual({ folder: unreadableFolder, credentialId: oauthId })
    expect(readBotToolOAuth(unreadableFolder, oauthId)).toMatchObject({ url, grant: 0 })

    _resetLostBotToolLoginsForTests()
    const missingFolder = tempDir('mcp-host-missing-oauth-')
    await changeBotToolServers(missingFolder, () => [
      { name: 'oauth-missing', url, credential: 'cred-missing-oauth-01' }
    ])
    await listMcpServers(missingFolder)
    await expect(lostBotToolLoginFix(url)).resolves.toBe('sign-in')
    const [missingServer] = await listMcpServers(missingFolder)
    expect(missingServer?.keyMissing).toBeUndefined()
    expect(missingServer?.signIn).toEqual({ state: 'lost' })

    const signedOutMissing = await signOutMcpServer(missingServer!.id, missingFolder)
    expect(signedOutMissing.signIn).toEqual({ state: 'lost' })
    const adopted = await mcpServerSignInKey(missingServer!.id, missingFolder, {})
    expect(adopted).toEqual({ folder: missingFolder, credentialId: 'cred-missing-oauth-01' })
    expect(readBotToolOAuth(missingFolder, 'cred-missing-oauth-01')).toMatchObject({
      url,
      grant: 0
    })
  })

  it('keeps an unreadable sign-in and its sign-out while the server has not answered', async () => {
    // Nothing listens here: the probe settles as unavailable (null), never as sign-in or key.
    const url = 'https://127.0.0.1:1/mcp'
    const folder = tempDir('mcp-host-unreadable-unknown-')
    const oauthId = newBotToolCredentialId()
    commitBotToolOAuth(folder, oauthId, () => ({ url, grant: 0, record: { resource: url } }))
    await changeBotToolServers(folder, () => [{ name: 'unknown', url, credential: oauthId }])
    installSealingKey('key-b')

    const [first] = await listMcpServers(folder)
    expect(first?.signIn).toEqual({ state: 'lost', unreadable: true })
    expect(first?.keyMissing).toBeUndefined()
    await expect(signOutMcpServer(first!.id, folder)).resolves.toMatchObject({
      signIn: { state: 'lost', unreadable: true }
    })

    await expect(lostBotToolLoginFix(url)).resolves.toBeNull()
    const [settled] = await listMcpServers(folder)
    expect(settled?.signIn).toEqual({ state: 'lost', unreadable: true })
    expect(settled?.keyMissing).toBeUndefined()
  })
})
