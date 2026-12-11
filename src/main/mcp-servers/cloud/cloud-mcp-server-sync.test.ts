import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../../bots/bot-tool-credentials'
import { botToolsPath } from '../../bots/bot-tools-file'
import { listMcpServers, removeMcpServer, setMcpServerWorkspaces } from '../mcp-host-list'
import { addMcpServers } from '../mcp-host-list-add'
import { parseCloudMcpList } from './cloud-mcp-list'
import { syncCloudMcpServers } from './cloud-mcp-server-sync'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('cloud-mcp-credentials-'))
  // orcad on a Cloud VM has its own store (orcad-host-adapters.ts); this stands in for it.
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

const PLACEHOLDER = 'orca-ph-mcp-0123456789abcdef0123-authorization-sbx_1'
const linear = {
  id: 'mcp_0123456789abcdef0123',
  name: 'linear',
  owner: 'org',
  agentsOff: ['codex'],
  transport: 'http',
  url: 'https://mcp.linear.app/mcp',
  headers: { Authorization: PLACEHOLDER }
}
const pg = {
  id: 'mcp_ffffffffffffffffffff',
  name: 'pg',
  owner: 'you',
  agentsOff: [],
  transport: 'command',
  command: 'npx',
  args: ['-y', 'pg-mcp'],
  envNames: ['DATABASE_URL']
}
const list = (...servers: unknown[]) => parseCloudMcpList(JSON.stringify({ version: 1, servers }))

describe('parseCloudMcpList', () => {
  it('reads usable servers and drops skipped, malformed or unknown-version lists', () => {
    expect(list(linear, pg).map((server) => server.name)).toEqual(['linear', 'pg'])
    expect(list({ ...linear, skip: 'needs-sign-in' }, pg).map((server) => server.name)).toEqual([
      'pg'
    ])
    expect(list({ ...linear, id: 'nope' })).toEqual([])
    expect(parseCloudMcpList(JSON.stringify({ version: 2, servers: [linear] }))).toEqual([])
    expect(parseCloudMcpList('not json')).toEqual([])
    expect(parseCloudMcpList(null)).toEqual([])
  })
})

describe('syncCloudMcpServers', () => {
  it("adds Orca Cloud's servers beside the host's own, shown and guarded as Orca Cloud's", async () => {
    const folder = tempDir('cloud-mcp-servers-')
    await addMcpServers(
      [{ name: 'linear', command: 'my-linear', args: [] }],
      { nameGiven: true },
      folder
    )
    expect(await syncCloudMcpServers(list(linear, pg), folder)).toBe(true)
    const servers = await listMcpServers(folder)
    const cloud = servers.filter((server) => server.plugin)
    expect(cloud.map((server) => [server.name, server.detail, server.agentsOff])).toEqual([
      ['linear-2', 'https://mcp.linear.app/mcp', ['codex']],
      ['pg', 'npx -y pg-mcp', []]
    ])
    expect(cloud[0]?.plugin).toEqual({ key: 'orca-cloud', name: 'Orca Cloud' })
    // The placeholder is not a secret, but it still goes to Orca's private store, not the list file.
    expect(readFileSync(botToolsPath(folder), 'utf8')).not.toContain(PLACEHOLDER)
    await expect(removeMcpServer(cloud[1]!.id, folder)).rejects.toMatchObject({
      code: 'mcp_server_from_plugin'
    })
  })

  it('writes nothing unchanged, keeps workspace switches, replaces a changed definition and removes dropped servers', async () => {
    const folder = tempDir('cloud-mcp-servers-')
    await syncCloudMcpServers(list(linear, pg), folder)
    expect(await syncCloudMcpServers(list(linear, pg), folder)).toBe(false)
    const id = (await listMcpServers(folder)).find((server) => server.name === 'pg')!.id
    const workspaces = { later: false, on: ['repo-1'], off: [] }
    await setMcpServerWorkspaces(id, workspaces, { folder })
    expect(
      await syncCloudMcpServers(list(linear, { ...pg, args: ['-y', 'pg-mcp@2'] }), folder)
    ).toBe(true)
    const updated = (await listMcpServers(folder)).find((server) => server.id === id)
    expect(updated).toMatchObject({ name: 'pg', detail: 'npx -y pg-mcp@2', workspaces })
    expect(await syncCloudMcpServers(list(pg), folder)).toBe(true)
    expect((await listMcpServers(folder)).map((server) => server.name)).toEqual(['pg'])
    expect(await syncCloudMcpServers([], folder)).toBe(true)
    expect(await listMcpServers(folder)).toEqual([])
  })
})
