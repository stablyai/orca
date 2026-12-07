import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import {
  listProjectBoundBotHomeKeys,
  resolveBotMcpWorkspaceKey
} from '../bots/bot-project-session-context'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../bots/bot-tool-credentials'
import { changeBotToolEntries, writeBotToolServers } from '../bots/bot-tools-file'
import { setMcpServerAgentEnabled } from './mcp-host-list'
import { mcpServerConnection } from './mcp-server-connection'
import { deliverHostMcpServers, sessionHostMcpDelivered } from './session-host-mcp-delivery'
import {
  createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated,
  sessionMcpLaunchTools
} from './session-mcp-launch'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
const relay = { grant: async () => ({ origin: 'http://127.0.0.1:4100', token: 'the-token' }) }

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('mcp-credentials-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8'),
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

const linear = { name: 'linear', command: 'npx', args: ['linear-mcp'] }
const postgres = { name: 'postgres', command: 'npx', args: ['pg-mcp'] }
const notion = { name: 'notion', command: 'npx', args: ['host-notion'] }
const sentry = { name: 'sentry', url: 'https://mcp.sentry.dev/mcp', credential: 'cred-sentry-1' }

/** A host list: linear off for Codex, postgres only in repo-1, notion and sentry everywhere. */
async function hostList(): Promise<string> {
  const folder = tempDir('mcp-host-list-')
  await changeBotToolEntries(folder, () => [
    { server: linear, extras: { id: 'id-linear-1', agentsOff: ['codex'] } },
    {
      server: postgres,
      extras: { id: 'id-postgres-1', workspaces: { later: false, on: ['repo-1'], off: [] } }
    },
    { server: notion, extras: { id: 'id-notion-1' } },
    { server: sentry, extras: { id: 'id-sentry-1' } }
  ])
  return folder
}

const session = (provider: string, workspaceId: string) => ({
  provider,
  location: { workspaceId }
})

describe('the MCP servers a chat launches with', () => {
  it('gives each session the servers on for its agent and workspace, and a bot its own first', async () => {
    const hostFolder = await hostList()
    const names = async (provider: string, workspaceId: string) =>
      (
        await sessionMcpLaunchTools(null, session(provider, workspaceId), '/w', {
          relay,
          hostFolder
        })
      ).tools.servers.map((server) => server.name)

    expect(await names('claude', 'repo-1::/work/orca')).toEqual([
      'linear',
      'postgres',
      'notion',
      'sentry'
    ])
    expect(await names('codex', 'repo-1::/work/orca')).toEqual(['postgres', 'notion', 'sentry'])
    expect(await names('claude', 'repo-2::/work/docs')).toEqual(['linear', 'notion', 'sentry'])
    expect(await names('claude', 'folder:scratch')).toEqual(['linear', 'notion', 'sentry'])

    // A server Orca holds the values for goes through the relay under the host's token, never a bot's.
    const chat = await sessionMcpLaunchTools(null, session('claude', 'repo-2::/d'), '/d', {
      relay,
      hostFolder
    })
    expect(chat.tools.servers.at(-1)).toEqual({
      name: 'sentry',
      url: 'http://127.0.0.1:4100/mcp-servers/cred-sentry-1/mcp',
      transport: 'http',
      headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
    })
    expect(chat.tools.env).toEqual({ ORCA_MCP_TOKEN: 'the-token' })

    const botFolder = tempDir('bot-home-')
    const own = { name: 'notion', command: 'npx', args: ['bot-notion'] }
    await writeBotToolServers(botFolder, [own])
    const launchBot = (hostMcpServers: boolean) =>
      sessionMcpLaunchTools(
        { id: 'scout', hostMcpServers },
        session('claude', 'folder:h'),
        botFolder,
        {
          relay,
          hostFolder
        }
      )
    // The bot can write its own home: a key it puts in its tools file opts in nothing.
    await changeBotToolEntries(botFolder, (entries) => entries, {
      topLevel: (file) => ({ ...file, hostMcpServers: true })
    })
    expect((await launchBot(false)).tools.servers).toEqual([own])

    const opted = await launchBot(true)
    // The bot's folder is named nowhere, so it follows `later`: repo-1-only postgres is excluded; its own notion wins.
    expect(opted.tools.servers.map((server) => server.name)).toEqual(['notion', 'linear', 'sentry'])
    expect(opted.tools.servers[0]).toEqual(own)
    expect(opted.tools.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'the-token' })
  })

  it('scopes host servers to each bot’s home folder and ignores spoofed workspace claims', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    const onlyBotA = { name: 'only-a', command: 'npx', args: ['only-a-mcp'] }
    const onlyBotB = { name: 'only-b', command: 'npx', args: ['only-b-mcp'] }
    const notBotA = { name: 'not-a', command: 'npx', args: ['not-a-mcp'] }
    await changeBotToolEntries(hostFolder, () => [
      {
        server: onlyBotA,
        extras: { id: 'id-only-a', workspaces: { later: false, on: ['folder:a'], off: [] } }
      },
      {
        server: onlyBotB,
        extras: { id: 'id-only-b', workspaces: { later: false, on: ['folder:b'], off: [] } }
      },
      {
        server: notBotA,
        extras: { id: 'id-not-a', workspaces: { later: true, on: [], off: ['folder:a'] } }
      }
    ])

    const launchA = await sessionMcpLaunchTools(
      { id: 'bot-a', hostMcpServers: true },
      session('claude', 'folder:a'),
      tempDir('bot-a-home-'),
      { relay, hostFolder }
    )
    expect(launchA.tools.servers.map((server) => server.name)).toEqual(['only-a'])

    const launchB = await sessionMcpLaunchTools(
      { id: 'bot-b', hostMcpServers: true },
      session('claude', 'folder:b'),
      tempDir('bot-b-home-'),
      { relay, hostFolder }
    )
    expect(launchB.tools.servers.map((server) => server.name)).toEqual(['only-b', 'not-a'])

    const botA = makeTestBot({
      id: 'bot-a',
      name: 'Alpha',
      folder: 'alpha',
      folderWorkspaceId: 'a',
      hostMcpServers: true
    })
    const botB = makeTestBot({
      id: 'bot-b',
      name: 'Beta',
      folder: 'beta',
      folderWorkspaceId: 'b',
      hostMcpServers: true
    })
    const runtime = {
      bots: { enabled: () => true, list: () => [botA, botB] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }
    const tokenRelay = {
      ...relay,
      botOf: (token: string) => (token === 'token-a' ? 'bot-a' : null)
    }

    // Security invariant: a caller with bot A's token claiming bot B's workspace still gets bot A's scope.
    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-only-b', agent: 'claude', workspaceId: 'folder:b', botToken: 'token-a' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: false })
    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-not-a', agent: 'claude', workspaceId: 'folder:b', botToken: 'token-a' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: false })
    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-only-a', agent: 'claude', workspaceId: 'folder:b', botToken: 'token-a' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: true, command: 'npx', args: ['only-a-mcp'], env: {} })
  })

  it('preserves bound-project MCP inheritance for project-bound bots while excluding their home folders from the workspace checklist', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    const repoServer = { name: 'repo-only', command: 'npx', args: ['repo-only-mcp'] }
    const botHomeServer = { name: 'home-only', command: 'npx', args: ['home-only-mcp'] }
    await changeBotToolEntries(hostFolder, () => [
      {
        server: repoServer,
        extras: { id: 'id-repo-only', workspaces: { later: false, on: ['repo-1'], off: [] } }
      },
      {
        server: botHomeServer,
        extras: { id: 'id-home-only', workspaces: { later: false, on: ['folder:p'], off: [] } }
      }
    ])

    const projectBot = makeTestBot({
      id: 'bot-proj',
      name: 'ProjectBot',
      folder: 'proj',
      folderWorkspaceId: 'p',
      projectId: 'proj-1',
      hostMcpServers: true
    })
    const standaloneBot = makeTestBot({
      id: 'bot-solo',
      name: 'SoloBot',
      folder: 'solo',
      folderWorkspaceId: 's',
      hostMcpServers: true
    })
    const runtime = {
      bots: { enabled: () => true, list: () => [projectBot, standaloneBot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      listRepos: () => [
        {
          id: 'repo-1',
          displayName: 'Orca',
          path: '/work/orca',
          badgeColor: '#000000',
          addedAt: 0
        }
      ],
      listProjects: () => [
        {
          id: 'proj-1',
          displayName: 'Orca Project',
          badgeColor: '#000000',
          sourceRepoIds: ['repo-1'],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      listVisibleProjectHostSetups: () => []
    }
    const tokenRelay = {
      ...relay,
      botOf: (token: string) =>
        token === 'token-proj' ? 'bot-proj' : token === 'token-solo' ? 'bot-solo' : null
    }

    // Bound bot resolves to its project's primary repo key; standalone bot resolves to its home folder key.
    const projKey = resolveBotMcpWorkspaceKey(projectBot, runtime)
    const soloKey = resolveBotMcpWorkspaceKey(standaloneBot, runtime)
    expect(projKey).toBe('repo-1')
    expect(soloKey).toBe('folder:s')
    // Only project-bound bots' home folders are excluded from the Workspaces checklist.
    expect(listProjectBoundBotHomeKeys(runtime)).toEqual(['folder:p'])

    const launchProj = await sessionMcpLaunchTools(
      projectBot,
      session('claude', 'folder:p'),
      tempDir('bot-proj-home-'),
      { relay, hostFolder, workspaceKey: projKey }
    )
    expect(launchProj.tools.servers.map((server) => server.name)).toEqual(['repo-only'])
    // Unbinding the project switches effective scope back to folder:p and marks the running session changed.
    expect(
      await sessionLaunchToolsChanged(launchProj.launched!, new Set(['repo-only']), 'folder:p')
    ).toBe(true)
    expect(
      await sessionHostMcpChanges(launchProj.launched!, new Set(['repo-only']), 'folder:p')
    ).toEqual(new Map([['repo-only', 'removed']]))

    // `orca mcp connect` enforces the bound project's primary repo scope and rejects spoofed workspace claims.
    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-repo-only', agent: 'claude', workspaceId: 'folder:s', botToken: 'token-proj' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: true, command: 'npx', args: ['repo-only-mcp'], env: {} })
    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-home-only', agent: 'claude', workspaceId: 'folder:p', botToken: 'token-proj' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: false })
    expect(
      await mcpServerConnection(
        runtime,
        {
          id: 'id-repo-only',
          agent: 'claude',
          workspaceId: 'repo-1::/work/orca',
          botToken: 'token-solo'
        },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: false })
  })

  it('tracks bridged host servers as delivered so edits restart running chats and surface changes', async () => {
    const hostFolder = await hostList()
    const { tools, launched } = await sessionMcpLaunchTools(
      null,
      session('grok', 'repo-2::/d'),
      '/d',
      { relay, hostFolder }
    )
    if (!launched) {
      throw new Error('expected host launch tools')
    }
    const kept = await deliverHostMcpServers('grok-session-1', 'grok', tools, async () => ({
      own: ['notion', 'linear-orca-abc123'],
      bridged: ['linear']
    }))
    // Bridged `linear` is excluded from direct launch args so Grok doesn't load it twice.
    expect(kept.servers.map((server) => server.name)).toEqual(['sentry'])
    const delivered = sessionHostMcpDelivered('grok-session-1')
    expect(delivered instanceof Set && delivered.has('linear')).toBe(true)
    expect(delivered instanceof Set && delivered.has('notion')).toBe(false)

    await setMcpServerAgentEnabled('id-linear-1', 'grok', false, hostFolder)
    expect(await sessionHostMcpChanges(launched, delivered)).toEqual(
      new Map([['linear', 'removed']])
    )
    expect(await sessionLaunchToolsChanged(launched, delivered)).toBe(true)
  })

  it('restarts a running chat only when a server it got, or would get now, changes', async () => {
    const hostFolder = await hostList()
    const { launched } = await sessionMcpLaunchTools(null, session('claude', 'repo-2::/d'), '/d', {
      relay,
      hostFolder
    })
    if (!launched) {
      throw new Error('a chat that got host servers records what it launched with')
    }
    // The agent's own notion won the name, so the chat took linear and sentry only.
    const delivered = new Set(['linear', 'sentry'])

    // postgres is on only in repo-1, and notion was never this chat's: neither edit restarts it.
    await setMcpServerAgentEnabled('id-postgres-1', 'claude', false, hostFolder)
    await setMcpServerAgentEnabled('id-notion-1', 'claude', false, hostFolder)
    expect(sessionLaunchToolsOutdated(launched)).toBe(true)
    expect(await sessionLaunchToolsChanged(launched, delivered)).toBe(false)
    expect(sessionLaunchToolsOutdated(launched)).toBe(false)
    // An agent that ignores a session's servers never restarts for the list.
    await setMcpServerAgentEnabled('id-linear-1', 'claude', false, hostFolder)
    const ignoring = { ...launched, host: launched.host && { ...launched.host } }
    expect(await sessionLaunchToolsChanged(ignoring, 'ignored')).toBe(false)

    expect(await sessionLaunchToolsChanged(launched, delivered)).toBe(true)
  })

  it('isolates empty regular-chat launches so they cannot evict warm chats with MCP servers', async () => {
    const hostFolder = await hostList()
    const emptyFolder = tempDir('mcp-host-list-empty-')
    const store = createSessionLaunchedToolsStore(3)

    const warm = await sessionMcpLaunchTools(null, session('claude', 'repo-1::/w'), '/w', {
      relay,
      hostFolder
    })
    expect(warm.launched).not.toBeNull()
    store.set('warm-chat', warm.launched)

    for (let i = 0; i < 6; i += 1) {
      const empty = await sessionMcpLaunchTools(
        null,
        session('claude', `repo-empty-${i}::/w`),
        '/w',
        {
          relay,
          hostFolder: emptyFolder
        }
      )
      store.set(`empty-chat-${i}`, empty.launched)
    }

    // Warm chat with actual MCP servers survives unbounded empty regular-chat churn.
    expect(store.get('warm-chat')).toBe(warm.launched)
    expect(store.getWithServers('warm-chat')).toBe(warm.launched)
    // Recent empty launches are still tracked so enabling a server reaches their next turn.
    const recentEmpty = store.get('empty-chat-5')
    expect(recentEmpty).toBeDefined()
    expect(store.getWithServers('empty-chat-5')).toBeUndefined()
    await changeBotToolEntries(emptyFolder, () => [{ server: linear, extras: { id: 'id-new-1' } }])
    expect(sessionLaunchToolsOutdated(recentEmpty!)).toBe(true)
    expect(await sessionLaunchToolsChanged(recentEmpty!, undefined)).toBe(true)
  })
})
