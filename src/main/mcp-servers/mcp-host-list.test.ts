import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsReader,
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolCredential,
  useBotToolCredentialsRoot
} from '../bots/tools/bot-tool-credentials'
import { botToolsPath, changeBotToolServers } from '../bots/tools/bot-tools-file'
import {
  listMcpServers,
  mcpServerDetails,
  readMcpHostList,
  setMcpAgentFileAllowed,
  setMcpServerAgentEnabled,
  setMcpServerEnabled,
  setMcpServerSharedProcess,
  setMcpServerWorkspaces,
  updateMcpServer
} from './mcp-host-list'
import {
  mcpServerForLaunch,
  mcpServerProblemTargets,
  mcpServersForLaunch
} from './mcp-host-list-launch'
import { sharedMcpProcessIds } from './mcp-shared-process-servers'
import { syncPluginMcpServers } from './mcp-plugin-server-sync'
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

  // Without a new revision, another window's open editor keeps its old version and loses its next edit.
  it('gives a server a new revision when only a masked argument changed', async () => {
    const folder = tempDir('mcp-host-list-')
    const command = { name: 'acme', command: 'npx', args: ['acme-mcp', '--token', 'made-up-a'] }
    const [added] = await addMcpServers([command], { nameGiven: true }, folder)
    await setMcpServerAgentEnabled(added.id, 'grok', false, folder)
    const [before] = await listMcpServers(folder)
    expect(before.revision).toEqual(added.revision)
    const { version } = await mcpServerDetails(added.id, folder)
    const args = ['acme-mcp', '--token', 'made-up-b']
    await updateMcpServer(added.id, version, { ...command, args, env: [] }, {}, folder)
    const [after] = await listMcpServers(folder)
    expect(after.detail).toBe(before.detail)
    expect(after.revision?.digest).not.toBe(before.revision?.digest)
    expect(JSON.stringify([before, after])).not.toContain('made-up')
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

  it('lets any client turn a server back on after an old phone turned it off for a versioned agent id', async () => {
    const folder = tempDir('mcp-host-list-')
    const [added] = await addMcpServers(
      [{ name: 'linear', url: 'https://mcp.linear.app/mcp', transport: 'http' }],
      { nameGiven: true },
      folder
    )

    const disabled = await setMcpServerAgentEnabled(added!.id, 'opencode2', false, folder)
    expect(disabled.agentsOff).toEqual(['opencode', 'opencode2'])

    const reenabled = await setMcpServerAgentEnabled(added!.id, 'opencode', true, folder)
    expect(reenabled.agentsOff).toEqual([])
  })

  it('disables a server without losing its agents, workspaces, shared-process flag, or saved credentials', async () => {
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
    const [command] = await addMcpServers(
      [{ name: 'docs', command: 'npx', args: ['-y', 'docs-mcp'] }],
      { nameGiven: true },
      folder
    )
    const workspaces = { later: false, on: ['repo-1'], off: [] }
    await setMcpServerAgentEnabled(added!.id, 'grok', false, folder)
    await setMcpServerWorkspaces(added!.id, workspaces, { folder })
    await setMcpServerSharedProcess(command!.id, true, folder)

    const disabledHttp = await setMcpServerEnabled(added!.id, false, folder)
    const disabledCmd = await setMcpServerEnabled(command!.id, false, folder)
    expect(disabledHttp).toMatchObject({
      disabled: true,
      agentsOff: ['grok'],
      workspaces
    })
    expect(disabledCmd).toMatchObject({
      disabled: true,
      sharedProcess: true
    })

    // Editing server settings while disabled preserves `disabled: true` and sealed credentials.
    const { version } = await mcpServerDetails(added!.id, folder)
    const edited = await updateMcpServer(
      added!.id,
      version,
      {
        name: 'sentry-paused',
        url: 'https://mcp.sentry.dev/mcp',
        transport: 'http',
        headers: [{ key: 'authorization', keep: true }]
      },
      {},
      folder
    )
    expect(edited.disabled).toBe(true)
    const [httpEntry] = stored(folder).servers
    expect(readBotToolCredential(folder, httpEntry.credential)?.headers).toEqual({
      authorization: SECRET
    })

    // Re-enabling clears `disabled` and restores all saved selections intact.
    const reenabledHttp = await setMcpServerEnabled(added!.id, true, folder)
    const reenabledCmd = await setMcpServerEnabled(command!.id, true, folder)
    expect(reenabledHttp.disabled).toBeUndefined()
    expect(reenabledHttp).toMatchObject({ agentsOff: ['grok'], workspaces })
    expect(reenabledCmd.disabled).toBeUndefined()
    expect(reenabledCmd.sharedProcess).toBe(true)
  })

  it('excludes disabled servers from launches, health-check targets, and shared processes', async () => {
    const folder = tempDir('mcp-host-list-')
    const [command] = await addMcpServers(
      [{ name: 'postgres', command: 'npx', args: ['-y', 'server-postgres'] }],
      { nameGiven: true },
      folder
    )
    await setMcpServerSharedProcess(command!.id, true, folder)

    await setMcpServerEnabled(command!.id, false, folder)
    expect((await mcpServersForLaunch('claude', 'any', folder)).servers).toEqual([])
    expect(await mcpServerForLaunch(command!.id, 'claude', 'any', folder)).toBeNull()
    expect((await mcpServerProblemTargets('claude', null, folder)).names.size).toBe(0)
    expect((await sharedMcpProcessIds(folder)).size).toBe(0)

    await setMcpServerEnabled(command!.id, true, folder)
    expect((await mcpServersForLaunch('claude', 'any', folder)).servers).toHaveLength(1)
    expect((await mcpServerForLaunch(command!.id, 'claude', 'any', folder))?.name).toBe('postgres')
    expect([...(await mcpServerProblemTargets('claude', null, folder)).names]).toEqual(['postgres'])
    expect([...(await sharedMcpProcessIds(folder)).keys()]).toEqual(['postgres'])
  })

  it('lets users disable plugin-contributed servers and preserves disabled across plugin syncs', async () => {
    const folder = tempDir('mcp-host-list-')
    const plugins = {
      declared: [
        {
          pluginKey: 'acme-plugin',
          pluginName: 'Acme Plugin',
          server: { name: 'acme-tools', command: 'npx', args: ['-y', 'acme-mcp'] }
        }
      ],
      held: new Set<string>()
    }
    await syncPluginMcpServers(plugins, {}, folder)
    const [added] = await listMcpServers(folder)
    expect(added?.plugin?.key).toBe('acme-plugin')

    const disabled = await setMcpServerEnabled(added!.id, false, folder)
    expect(disabled.disabled).toBe(true)
    expect((await mcpServersForLaunch('claude', 'any', folder)).servers).toEqual([])

    await syncPluginMcpServers(
      {
        declared: [
          {
            pluginKey: 'acme-plugin',
            pluginName: 'Acme Plugin',
            server: { name: 'acme-tools', command: 'npx', args: ['-y', 'acme-mcp@latest'] }
          }
        ],
        held: new Set<string>()
      },
      {},
      folder
    )
    const [afterSync] = await listMcpServers(folder)
    expect(afterSync?.disabled).toBe(true)
    expect((await mcpServersForLaunch('claude', 'any', folder)).servers).toEqual([])
  })
})
