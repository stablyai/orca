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
const installSealingKey = (tag: string): void =>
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
  return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/mcp`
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
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
  )
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('host MCP lost and unreadable credentials', () => {
  it('marks unreadable and missing key-only servers as keyMissing, rejects signIn, and recovers on update', async () => {
    const url = await startServer((path) => ({
      status: path === '/mcp' ? 401 : 404,
      body: '{"error":"unauthorized"}'
    }))
    const folder = tempDir('mcp-host-lost-key-')
    const [added, lan] = await addMcpServers(
      [
        { name: 'keyed', url, transport: 'http', headers: { 'X-Api-Key': 'old-key' } },
        {
          name: 'ai-memory',
          url: 'http://ai-memory:49374/mcp',
          transport: 'http',
          headers: { Authorization: 'Bearer s' }
        }
      ],
      { nameGiven: true },
      folder
    )
    installSealingKey('key-b')
    const rawBefore = readFileSync(botToolCredentialsPath(folder), 'utf8')

    // Plain-HTTP non-loopback classifies synchronously on the very first list call.
    const first = await listMcpServers(folder)
    expect(first.find((s) => s.id === lan!.id)).toMatchObject({
      keyMissing: true,
      signIn: { state: 'lost', unreadable: true }
    })

    await expect(lostBotToolLoginFix(url)).resolves.toBe('key')
    const keyed = (await readMcpHostList(folder)).servers.find((s) => s.id === added!.id)
    expect(keyed).toMatchObject({ keyMissing: true, signIn: { state: 'lost', unreadable: true } })

    await expect(mcpServerSignInKey(added!.id, folder, {})).rejects.toMatchObject({
      code: 'unsupported'
    })
    expect(readFileSync(botToolCredentialsPath(folder), 'utf8')).toBe(rawBefore)

    const { version } = await mcpServerDetails(added!.id, folder)
    const updated = await updateMcpServer(
      added!.id,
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
    const storedEntry = JSON.parse(readFileSync(botToolsPath(folder), 'utf8')).servers.find(
      (s: { name: string }) => s.name === 'keyed'
    )
    expect(readBotToolCredential(folder, storedEntry.credential)?.headers).toEqual({
      'X-Api-Key': 'fresh-key'
    })

    const missingFolder = tempDir('mcp-host-missing-key-')
    await changeBotToolServers(missingFolder, () => [
      { name: 'missing', url, credential: 'cred-missing-key-01' }
    ])
    const [missing] = await listMcpServers(missingFolder)
    expect(missing?.keyMissing).toBe(true)
    expect(missing?.signIn).toBeUndefined()
  })

  it('keeps lost unreadable, missing, and unreachable OAuth servers as signIn lost with adoption and sign-out', async () => {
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
    expect((await signOutMcpServer(unreadableServer!.id, unreadableFolder)).signIn).toEqual({
      state: 'lost',
      unreadable: true
    })
    expect(await mcpServerSignInKey(unreadableServer!.id, unreadableFolder, {})).toEqual({
      folder: unreadableFolder,
      credentialId: oauthId
    })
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
    expect((await signOutMcpServer(missingServer!.id, missingFolder)).signIn).toEqual({
      state: 'lost'
    })
    expect(await mcpServerSignInKey(missingServer!.id, missingFolder, {})).toEqual({
      folder: missingFolder,
      credentialId: 'cred-missing-oauth-01'
    })

    // Unreachable HTTPS server: probe settles null, keeps unreadable signIn and sign-out, never keyMissing.
    const unreachableUrl = 'https://127.0.0.1:1/mcp'
    const unknownFolder = tempDir('mcp-host-unreadable-unknown-')
    const unknownId = newBotToolCredentialId()
    installSealingKey('key-a')
    commitBotToolOAuth(unknownFolder, unknownId, () => ({
      url: unreachableUrl,
      grant: 0,
      record: { resource: unreachableUrl }
    }))
    await changeBotToolServers(unknownFolder, () => [
      { name: 'unknown', url: unreachableUrl, credential: unknownId }
    ])
    installSealingKey('key-b')

    const [first] = await listMcpServers(unknownFolder)
    expect(first?.signIn).toEqual({ state: 'lost', unreadable: true })
    expect(first?.keyMissing).toBeUndefined()
    await expect(signOutMcpServer(first!.id, unknownFolder)).resolves.toMatchObject({
      signIn: { state: 'lost', unreadable: true }
    })
    await expect(lostBotToolLoginFix(unreachableUrl)).resolves.toBeNull()
    expect((await listMcpServers(unknownFolder))[0]).toMatchObject({
      signIn: { state: 'lost', unreadable: true }
    })
    expect((await listMcpServers(unknownFolder))[0]?.keyMissing).toBeUndefined()
  })
})
