import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  botToolCredentialsReader,
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolCredential,
  useBotToolCredentialsRoot
} from '../bots/bot-tool-credentials'
import { botToolsPath, changeBotToolServers } from '../bots/bot-tools-file'
import {
  listMcpServers,
  mcpServerDetails,
  readMcpHostList,
  removeMcpServer,
  setMcpAgentFileAllowed,
  setMcpServerAgentEnabled,
  setMcpServerWorkspaces,
  updateMcpServer
} from './mcp-host-list'
import { mcpServersForLaunch } from './mcp-host-list-launch'
import { addMcpServers } from './mcp-host-list-add'

const SECRET = 'sk-live-secret-value'
const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
const stored = (folder: string) => JSON.parse(readFileSync(botToolsPath(folder), 'utf8'))

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('mcp-host-credentials-'))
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

describe("a host's MCP server list", () => {
  // A repo's "Add a server for this repo": a second call to limit it could fail and leave it on everywhere.
  it('routes exactly one account per workspace without sharing credentials or falling back on removal', async () => {
    const folder = tempDir('mcp-accounts-')
    const url = 'https://example.test/mcp'
    const [first] = await addMcpServers(
      [{ name: 'work', url, headers: { authorization: 'work-key' } }],
      { nameGiven: true, agentsOff: ['codex'] },
      folder
    )
    const [second] = await addMcpServers(
      [{ name: 'personal', url, headers: { authorization: 'personal-key' } }],
      { nameGiven: true, accountOf: first.id },
      folder
    )
    const launch = async (key: string, agent = 'unharnessed') =>
      (await mcpServersForLaunch(agent, { key }, folder)).servers
    const [original] = await launch('repo')
    expect(original.name).toBe('work')
    expect(second.accountGroup).toBeTruthy()
    expect((await listMcpServers(folder))[0].accountGroup).toBe(second.accountGroup)
    await setMcpServerWorkspaces(second.id, { later: false, on: ['repo'], off: [] }, { folder })
    const selected = await launch('repo')
    expect(selected.map((server) => server.name)).toEqual(['personal'])
    expect(selected[0]).toHaveProperty('credential')
    expect(selected[0]).not.toHaveProperty(
      'credential',
      'credential' in original ? original.credential : undefined
    )
    expect(await launch('repo', 'codex')).toEqual([])
    expect(await launch('folder:team')).toEqual([original])
    await setMcpServerWorkspaces(
      second.id,
      { later: true, on: [], off: ['folder:team'] },
      { folder }
    )
    expect(await launch('new')).toEqual(selected)
    expect(await launch('folder:team')).toEqual([original])
    await removeMcpServer(second.id, folder)
    expect(await launch('repo')).toEqual([])
    expect(await launch('folder:team')).toEqual([original])
  })

  it('stores the workspaces an add names with the server, in the same write', async () => {
    const folder = tempDir('mcp-host-list-')
    const onlyHere = { later: false, on: ['repo-1'], off: [] }
    const [added] = await addMcpServers(
      [{ name: 'postgres', command: 'npx', args: ['-y', 'server-postgres'] }],
      { nameGiven: true, workspaces: onlyHere },
      folder
    )
    expect(added.workspaces).toEqual(onlyHere)
    expect((await listMcpServers(folder))[0]?.workspaces).toEqual(onlyHere)
  })

  it('keeps each server’s id, agents and workspaces and the agent-file consent through edits, and header values sealed', async () => {
    const folder = tempDir('mcp-host-list-')
    const [added] = await addMcpServers(
      [
        {
          name: 'sentry',
          url: 'https://mcp.sentry.dev/mcp',
          transport: 'http',
          headers: { authorization: SECRET }
        }
      ],
      { nameGiven: true },
      folder
    )
    await setMcpServerAgentEnabled(added.id, 'grok', false, folder)
    await setMcpAgentFileAllowed('cursor', true, folder)
    const { version } = await mcpServerDetails(added.id, folder)
    // A switch flipped while the editor is open doesn't make its save stale.
    const workspaces = { later: false, on: ['repo-1', 'folder:notes'], off: ['repo-2'] }
    await setMcpServerWorkspaces(added.id, workspaces, { folder })
    // A bot-tools write that knows nothing of these keys keeps them.
    await changeBotToolServers(folder, (servers) => [...servers])
    const updated = await updateMcpServer(
      added.id,
      version,
      {
        name: 'sentry-work',
        url: 'https://mcp.sentry.dev/mcp',
        transport: 'http',
        headers: [{ key: 'authorization', keep: true }]
      },
      {},
      folder
    )

    // The answer is the stored row: its headers went to the store, so the relay signs it in.
    expect(updated.remote).toBe(false)
    expect(await listMcpServers(folder)).toEqual([
      expect.objectContaining({
        id: added.id,
        name: 'sentry-work',
        agentsOff: ['grok'],
        workspaces,
        sharedProcess: false
      })
    ])
    expect((await readMcpHostList(folder)).agentFiles).toEqual({
      grok: false,
      cursor: true,
      droid: false,
      antigravity: false
    })
    const [entry] = stored(folder).servers
    expect(JSON.stringify(stored(folder))).not.toContain(SECRET)
    expect(readBotToolCredential(folder, entry.credential)?.headers).toEqual({
      authorization: SECRET
    })
  })

  it('gives a hand-edited entry an id once, and a server whose workspaces it can’t read is on nowhere', async () => {
    const folder = tempDir('mcp-host-list-')
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [
          { name: 'pg', command: 'npx', args: ['server-postgres'], workspaces: { later: 'yes' } },
          { name: 'docs', command: 'docs-mcp', args: [] }
        ]
      })
    )

    const [pg, docs] = await listMcpServers(folder)
    expect(pg?.workspaces).toEqual({ later: false, on: [], off: [] })
    expect(docs?.workspaces).toEqual({ later: true, on: [], off: [] })
    expect(stored(folder).servers.map((server: { id: string }) => server.id)).toEqual([
      pg?.id,
      docs?.id
    ])
    expect((await listMcpServers(folder)).map((server) => server.id)).toEqual([pg?.id, docs?.id])
  })

  // Two editors open on "All workspaces": each saves its own exclusion from what it was showing.
  it('keeps an exclusion another editor saved while this one still showed the old choice', async () => {
    const folder = tempDir('mcp-host-list-')
    const [added] = await addMcpServers(
      [{ name: 'postgres', command: 'npx', args: ['-y', 'server-postgres'] }],
      { nameGiven: true },
      folder
    )
    const shown = { later: true, on: [], off: [] }
    await setMcpServerWorkspaces(
      added.id,
      { later: true, on: [], off: ['repo-x'] },
      { base: shown, folder }
    )
    const saved = await setMcpServerWorkspaces(
      added.id,
      { later: true, on: [], off: ['repo-y'] },
      { base: shown, folder }
    )
    expect(saved.workspaces).toEqual({ later: true, on: [], off: ['repo-x', 'repo-y'] })
  })

  it('mints a new header credential and drops the old OAuth credential when adding headers to an OAuth server', async () => {
    const folder = tempDir('mcp-host-list-')
    const oauthId = newBotToolCredentialId()
    const url = 'https://mcp.oauth.example/mcp'
    commitBotToolOAuth(folder, oauthId, () => ({ url, grant: 0, record: { resource: url } }))
    await changeBotToolServers(folder, () => [{ name: 'oauth-srv', url, credential: oauthId }])
    const [added] = await listMcpServers(folder)
    const { version } = await mcpServerDetails(added!.id, folder)

    const updated = await updateMcpServer(
      added!.id,
      version,
      {
        name: 'oauth-srv',
        url,
        transport: 'http',
        headers: [{ key: 'Authorization', value: 'Bearer manual-token' }]
      },
      {},
      folder
    )
    expect(updated.signIn).toBeUndefined()
    const [entry] = stored(folder).servers
    expect(entry.credential).not.toBe(oauthId)
    expect(readBotToolCredential(folder, entry.credential)?.headers).toEqual({
      Authorization: 'Bearer manual-token'
    })
    expect(botToolCredentialsReader(folder).oauth(oauthId)).toBeNull()
  })
})
