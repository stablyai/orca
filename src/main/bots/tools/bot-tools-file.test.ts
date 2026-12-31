import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from './bot-tool-credentials'
import type { BotToolsHome } from './bot-tools-host'
import { forgetBotTools, removeBotTool } from './bot-tools-removal'
import { toClaudeTrustKey } from '../../claude/configuration/claude-folder-trust-file'
import {
  botOwnTool,
  botToolsPath,
  changeBotToolServers,
  readBotToolServers,
  writeBotToolServers
} from './bot-tools-file'

// The worker's entry is build output; its real edit runs here instead.
vi.mock('../../claude-accounts/profiles/setup/claude-profile-setup-worker', async () => {
  const { dropClaudeConfigServers } =
    await import('../../claude/configuration/claude-config-server-drop')
  return {
    runClaudeConfigServerDropInWorker: async (
      drop: Parameters<typeof dropClaudeConfigServers>[0]
    ) => dropClaudeConfigServers(drop)
  }
})

const style = process.platform === 'win32' ? 'win32' : 'posix'
const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('bot-tool-credentials-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/, '$1'),
    describeProtectionGap: () => null
  })
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const notion = { name: 'notion', url: 'https://mcp.notion.com/mcp' }
const SECRET = 'sk-live-secret-value'

describe("a bot's tools file", () => {
  // `claude mcp remove` and either CLI's `mcp logout` delete a sign-in the owner's own server shares.
  it.each(['claude', 'codex'] as const)(
    "removes a tool without running %s, and keeps the rest of the owner's config",
    async (agent) => {
      const root = realpathSync(tempDir('bot-tools-remove-'))
      const script = join(root, 'cli.cjs')
      const ran = join(root, 'ran')
      const config = join(root, '.claude.json')
      const signInFolder = join(root, 'sign-in')
      const owners = { mcpServers: { notion }, projects: { '/repo': { mcpServers: { notion } } } }
      const mirror = (mcpServers: object) => ({
        ...owners,
        projects: { ...owners.projects, [toClaudeTrustKey(signInFolder, style)]: { mcpServers } }
      })
      writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`)
      writeFileSync(config, JSON.stringify(mirror({ notion, linear: {} })))
      mkdirSync(signInFolder)
      const cli: BotToolsHome = {
        agent,
        botId: 'scout',
        folder: root,
        signInFolder,
        command: process.execPath,
        prefixArgs: [script],
        env: {},
        accountHome: root
      }
      await writeBotToolServers(root, [notion, { name: 'linear', url: 'https://linear.test/mcp' }])
      const saved = () => JSON.parse(readFileSync(config, 'utf8'))

      await removeBotTool(cli, 'notion')
      expect((await readBotToolServers(root)).map(({ name }) => name)).toEqual(['linear'])
      expect(saved()).toEqual(mirror(agent === 'claude' ? { linear: {} } : { notion, linear: {} }))

      // Claude's own command gets past both; a leftover here can hold a key.
      mkdirSync(`${config}.lock`)
      if (style === 'posix') {
        chmodSync(config, 0o400)
      }
      await forgetBotTools(cli)
      expect(saved()).toEqual(mirror(agent === 'claude' ? {} : { notion, linear: {} }))
      expect(existsSync(signInFolder)).toBe(false)
      expect(existsSync(ran)).toBe(false)
    }
  )

  it('keeps header values out of the file, sealed in the host store bound to the address', async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
    const text = readFileSync(botToolsPath(folder), 'utf8')
    expect(text).not.toContain(SECRET)
    const [server] = await readBotToolServers(folder)
    expect(server).toMatchObject({ name: 'notion', url: notion.url })
    expect(server && 'headers' in server ? server.headers : undefined).toBeUndefined()
    const id = server && 'credential' in server ? server.credential : undefined
    expect(id).toBeTruthy()
    expect(readFileSync(botToolCredentialsPath(folder), 'utf8')).not.toContain(SECRET)
    expect(readBotToolCredential(folder, id!)).toEqual({
      url: notion.url,
      headers: { authorization: SECRET }
    })
  })

  it('lists a command without the credentials in its arguments', () => {
    const detail = (...args: string[]): string =>
      botOwnTool({ name: 'acme', command: 'npx', args }, tempDir('bot-home-')).detail
    expect(
      detail('mcp-remote', 'https://acme.test/mcp', '--header', 'Authorization: ApiKey made up')
    ).toBe('npx mcp-remote https://acme.test/mcp --header Authorization: [redacted]')
    expect(detail('acme-mcp', '--api-key', 'made-up', '--port', '80')).toBe(
      'npx acme-mcp --api-key [redacted] --port 80'
    )
    for (const arg of [
      '--token=made-up',
      '--token=two made-up',
      '--header=Authorization: ApiKey made-up',
      '--header=X-Custom: made-up',
      '-H=X-Custom: made-up',
      '-HX-Custom: made-up',
      'https://acme.test/mcp?token=made-up',
      'postgres://user:made-up@db.test/app'
    ]) {
      expect(detail('acme-mcp', arg)).not.toContain('made-up')
    }
    for (const [arg, shown] of [
      ['postgresql://admin:hunter2@db/prod', 'postgresql://[redacted]@db/prod'],
      ['postgres://admin:p@ss@db/prod', 'postgres://[redacted]@db/prod'],
      ['postgres://admin:p?ss@db/prod', 'postgres://[redacted]@db/prod'],
      ['postgres://us?er:pw@host', 'postgres://[redacted]@host'],
      ['https://us?er=x:pw@host', 'https://[redacted]@host'],
      ['redis://:hunter2@cache:6379', 'redis://[redacted]@cache:6379'],
      ['mongodb+srv://tok3n@h/x', 'mongodb+srv://[redacted]@h/x']
    ]) {
      expect(detail('acme-mcp', arg)).toBe(`npx acme-mcp ${shown}`)
    }
    const plain = ['-y', '@acme/mcp@1.2.0', '--dir', '/srv/data', 'C:\\srv\\data', 'npm:acme@1.0.0']
    expect(detail(...plain)).toBe(`npx ${plain.join(' ')}`)
  })

  it('lists a remote server URL without embedded credentials', () => {
    const detail = (url: string): string =>
      botOwnTool({ name: 'acme', url }, tempDir('bot-home-')).detail
    const ghToken = `ghp_${'a'.repeat(36)}`
    for (const url of [
      'https://acme.test/mcp?token=made-up',
      'https://server.smithery.ai/@owner/mcp?api_key=made-up&profile=prod',
      'https://acme.test/mcp?access_token=made-up',
      'https://acme.test/mcp?secret=made-up',
      'https://user:made-up@acme.test/mcp'
    ]) {
      const redacted = detail(url)
      expect(redacted).not.toContain('made-up')
      expect(new URL(redacted).hostname).toBe(new URL(url).hostname)
    }
    expect(detail('https://al:hunter2@api.example.com/c?e=a@b.com')).toBe(
      'https://[redacted]@api.example.com/c?e=a@b.com'
    )
    expect(detail('https://us?er:pw@host')).toBe('https://[redacted]@host')
    expect(detail('https://api.example.com?db=postgres://al:p@ss@db')).toBe(
      'https://api.example.com?db=postgres://[redacted]@db'
    )
    const tokenUrl = `https://acme.test/mcp/${ghToken}`
    const redactedTokenUrl = detail(tokenUrl)
    expect(redactedTokenUrl).not.toContain(ghToken)
    expect(new URL(redactedTokenUrl).hostname).toBe('acme.test')
    for (const plain of [
      'https://mcp.notion.com/mcp',
      'https://api.example.com?email=alice@example.com',
      'https://server.smithery.ai/@owner/mcp?profile=prod'
    ]) {
      expect(detail(plain)).toBe(plain)
    }
  })

  it('moves values an older Orca left inline the first time the file is read', async () => {
    const folder = tempDir('bot-tools-file-')
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [{ ...notion, transport: 'http', headers: { 'x-api-key': SECRET } }]
      })
    )
    const [server] = await readBotToolServers(folder)
    expect(readFileSync(botToolsPath(folder), 'utf8')).not.toContain(SECRET)
    const id = server && 'credential' in server ? server.credential : ''
    expect(readBotToolCredential(folder, id!)?.headers).toEqual({ 'x-api-key': SECRET })
    // Read again: nothing left to move, the same credential stays.
    expect(await readBotToolServers(folder)).toEqual([server])
  })

  // A hand edit pointed a signed-in row elsewhere and left values inline: the row starts a new
  // sign-in for its address instead of every read of the file being refused.
  it('reads a row whose sign-in is for another address, with values left inline', async () => {
    const folder = tempDir('bot-tools-file-')
    const credential = newBotToolCredentialId()
    commitBotToolOAuth(folder, credential, () => ({
      url: 'https://elsewhere.example.com/mcp',
      grant: 0,
      record: { resource: 'https://elsewhere.example.com/mcp' }
    }))
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [{ ...notion, transport: 'http', credential, headers: { 'x-api-key': SECRET } }]
      })
    )
    const [server] = await readBotToolServers(folder)
    expect(readFileSync(botToolsPath(folder), 'utf8')).not.toContain(SECRET)
    const id = server && 'credential' in server ? server.credential : ''
    expect(id).not.toBe(credential)
    expect(readBotToolOAuth(folder, id!)?.url).toBe(notion.url)
  })
})

describe('an edited tool', () => {
  it('keeps its credential id, so a running chat’s relay address gets the new value', async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
    const [before] = await readBotToolServers(folder)
    const id = before && 'credential' in before ? before.credential! : ''
    await changeBotToolServers(
      folder,
      (servers) =>
        servers.map(() => ({
          name: 'renamed',
          url: notion.url,
          headers: { authorization: 'rotated' }
        })),
      undefined,
      { from: 'notion', to: 'renamed' }
    )
    const [after] = await readBotToolServers(folder)
    expect(after && 'credential' in after ? after.credential : null).toBe(id)
    expect(readBotToolCredential(folder, id)?.headers).toEqual({ authorization: 'rotated' })
  })
})

describe('saving a tool', () => {
  // Windows ignores folder modes, and the atomic writer retries permission errors there.
  it.skipIf(process.platform === 'win32')(
    'leaves the saved values as they were when the file write throws',
    async () => {
      const folder = tempDir('bot-tools-file-')
      await writeBotToolServers(folder, [
        { ...notion, url: 'https://old.test/mcp', headers: { authorization: 'old' } }
      ])
      const [server] = await readBotToolServers(folder)
      const id = server && 'credential' in server ? server.credential! : ''
      chmodSync(join(folder, '.orca'), 0o500)
      try {
        await expect(
          changeBotToolServers(folder, () => [
            { ...notion, url: 'https://new.test/mcp', headers: { authorization: 'new' } }
          ])
        ).rejects.toThrow()
      } finally {
        chmodSync(join(folder, '.orca'), 0o700)
      }
      expect(readBotToolCredential(folder, id)).toEqual({
        url: 'https://old.test/mcp',
        headers: { authorization: 'old' }
      })
    }
  )
})
