import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  loadAcpLaunchMcpInputs,
  resolveAcpLaunchMcpServers
} from '../acp/launch/acp-structured-launch-mcp'
import { readOmpMcpServers } from '../omp/omp-mcp-servers'
import { SessionMcpTools } from './session-mcp-tools'
import {
  diffProjectBoundBotMcpScopes,
  listProjectBoundBotHomeKeys,
  resolveBotMcpWorkspaceKey,
  snapshotProjectBoundBotMcpScopes
} from '../bots/bot-project-session-context'
import { useBotToolCredentialsRoot } from '../bots/bot-tool-credentials'
import { changeBotToolEntries, writeBotToolServers } from '../bots/bot-tools-file'
import { mcpAgentFileEntry, mcpAgentFileEntryName } from './agent-files/mcp-agent-file-entry'
import { setMcpServerAgentEnabled } from './mcp-host-list'
import { mcpServerConnection } from './mcp-server-connection'
import { initOrcaProfilePaths } from '../orca-profiles/profile-storage-paths'
import { withKnownSessionMcpServers } from './session-mcp-at-rest'
import {
  deliverHostMcpServers,
  deliverHostMcpServersBesideConfig,
  sessionHostMcpDelivered
} from './session-host-mcp-delivery'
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
async function hostList(folder = tempDir('mcp-host-list-')): Promise<string> {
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

  it('scopes project-bound bots to local project repos and falls back to home for standalone or SSH-only projects', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    await changeBotToolEntries(hostFolder, () => [
      {
        server: { name: 'repo-only', command: 'npx', args: ['repo-only-mcp'] },
        extras: { id: 'id-repo-only', workspaces: { later: false, on: ['repo-1'], off: [] } }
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
    const sshProjectBot = makeTestBot({
      id: 'bot-ssh-proj',
      name: 'SshProjectBot',
      folder: 'ssh-proj',
      folderWorkspaceId: 'r',
      projectId: 'proj-ssh',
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
      bots: { enabled: () => true, list: () => [projectBot, sshProjectBot, standaloneBot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      listRepos: () => [
        {
          id: 'repo-1',
          displayName: 'Orca',
          path: '/work/orca',
          badgeColor: '#000000',
          addedAt: 0
        },
        {
          id: 'ssh-repo',
          displayName: 'Remote',
          path: '/remote/orca',
          badgeColor: '#000000',
          addedAt: 0,
          connectionId: 'ssh-host'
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
        },
        {
          id: 'proj-ssh',
          displayName: 'SSH Project',
          badgeColor: '#000000',
          sourceRepoIds: ['ssh-repo'],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      listVisibleProjectHostSetups: () => []
    }
    const tokenRelay = {
      ...relay,
      botOf: (token: string) => (token === 'token-proj' ? 'bot-proj' : null)
    }

    expect(resolveBotMcpWorkspaceKey(projectBot, runtime)).toBe('repo-1')
    expect(resolveBotMcpWorkspaceKey(standaloneBot, runtime)).toBe('folder:s')
    expect(resolveBotMcpWorkspaceKey(sshProjectBot, runtime)).toBe('folder:r')
    // Only project-bound bots resolving to a local project repo have their home hidden from the checklist.
    expect(listProjectBoundBotHomeKeys(runtime)).toEqual(['folder:p'])

    expect(
      await mcpServerConnection(
        runtime,
        { id: 'id-repo-only', agent: 'claude', workspaceId: 'folder:s', botToken: 'token-proj' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: true, command: 'npx', args: ['repo-only-mcp'], env: {} })
  })

  it('diffs project-bound bot MCP scope snapshots across repo removal, re-add, and primary repo changes', () => {
    const projectBot = makeTestBot({ id: 'bot-proj', folderWorkspaceId: 'p', projectId: 'proj-1' })
    const repoA = {
      id: 'repo-a',
      displayName: 'A',
      path: '/work/a',
      badgeColor: '#000000',
      addedAt: 0
    }
    const repoB = {
      id: 'repo-b',
      displayName: 'B',
      path: '/work/b',
      badgeColor: '#000000',
      addedAt: 0
    }
    const storeOf = (repoIds: string[]) => {
      const repos = [repoA, repoB].filter((repo) => repoIds.includes(repo.id))
      return {
        getRepo: (id: string) => repos.find((repo) => repo.id === id),
        getProjects: () => [
          {
            id: 'proj-1',
            displayName: 'Project',
            badgeColor: '#000000',
            sourceRepoIds: repoIds,
            createdAt: 0,
            updatedAt: 0
          }
        ],
        getProjectHostSetups: () => []
      }
    }

    // Cold-start after removing the last local repo still invalidates both exclusions and bot tools.
    const noLocal = snapshotProjectBoundBotMcpScopes([projectBot], storeOf([]))
    expect(diffProjectBoundBotMcpScopes(null, noLocal)).toEqual({
      changedBotIds: ['bot-proj'],
      homeKeysChanged: true
    })

    // Unrelated catalog change with no scope shift emits neither notice.
    expect(diffProjectBoundBotMcpScopes(noLocal, noLocal)).toEqual({
      changedBotIds: [],
      homeKeysChanged: false
    })

    // Adding local repo A hides the bot home folder again and updates the bot's workspace key.
    const withA = snapshotProjectBoundBotMcpScopes([projectBot], storeOf(['repo-a']))
    expect(diffProjectBoundBotMcpScopes(noLocal, withA)).toEqual({
      changedBotIds: ['bot-proj'],
      homeKeysChanged: true
    })

    // Switching primary local repo A -> B updates the bot's workspace key without changing home exclusions.
    const withB = snapshotProjectBoundBotMcpScopes([projectBot], storeOf(['repo-b', 'repo-a']))
    expect(diffProjectBoundBotMcpScopes(withA, withB)).toEqual({
      changedBotIds: ['bot-proj'],
      homeKeysChanged: false
    })

    // Removing the last local repo un-hides the bot home folder and resets the bot to folder:<home>.
    expect(diffProjectBoundBotMcpScopes(withB, noLocal)).toEqual({
      changedBotIds: ['bot-proj'],
      homeKeysChanged: true
    })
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

  it('excludes disabled and tool-restricted synced bridge aliases under directBridgedMcp while keeping non-direct behavior', async () => {
    const root = tempDir('mcp-direct-bridged-')
    const userDataPath = join(root, 'orca-data')
    const hostFolder = await hostList(join(userDataPath, 'mcp-servers'))
    const chatHome = join(root, 'antigravity-agy-chat')
    mkdirSync(join(chatHome, 'config'), { recursive: true })
    setAppEnvironment({
      getPath: () => userDataPath,
      getAppPath: () => userDataPath,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      getCliLauncherPath: () => null,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    initOrcaProfilePaths()

    const bridge = (id: string) =>
      mcpAgentFileEntry(
        { userDataPath, launcher: '/usr/local/bin/orca' },
        id,
        'antigravity',
        'linux'
      )
    writeFileSync(
      join(chatHome, 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          [mcpAgentFileEntryName('linear', userDataPath)]: {
            ...bridge('id-linear-1'),
            disabledTools: []
          },
          [mcpAgentFileEntryName('notion', userDataPath)]: {
            ...bridge('id-notion-1'),
            disabledTools: ['delete_file']
          },
          [mcpAgentFileEntryName('sentry', userDataPath)]: {
            ...bridge('id-sentry-1'),
            enabledTools: []
          },
          [mcpAgentFileEntryName('postgres', userDataPath)]: {
            ...bridge('id-postgres-1'),
            disabled: true
          }
        }
      })
    )

    const { tools } = await sessionMcpLaunchTools(
      null,
      session('antigravity', 'repo-1::/work/orca'),
      '/work/orca',
      { relay, hostFolder }
    )
    const direct = await loadAcpLaunchMcpInputs(
      { agent: 'antigravity', directBridgedMcp: true },
      {
        readOnly: null,
        record: { sessionId: 'agy-direct-1' },
        toolServers: async () => tools
      },
      {
        cwd: '/work/orca',
        env: { GEMINI_HOME: chatHome },
        envToDelete: [],
        inherited: {},
        launchedVersion: '1.6.0'
      }
    )
    expect(direct.tools.servers.map((server) => server.name)).toEqual(['linear'])
    expect(sessionHostMcpDelivered('agy-direct-1')).toEqual(new Set(['linear']))

    const trayLaunch = (running: boolean) => ({
      sessionId: 'agy-direct-1',
      agent: 'antigravity',
      workspaceId: 'repo-1::/work/orca',
      cwd: async () => '/work/orca',
      accountHome: { variable: 'GEMINI_HOME', path: chatHome },
      running,
      manages: false
    })
    const summarize = (result: Awaited<ReturnType<typeof withKnownSessionMcpServers>>) =>
      'servers' in result
        ? result.servers?.map(({ name, source, status }) => ({ name, source, status }))
        : undefined
    const atRest = await withKnownSessionMcpServers({ status: 'unsupported' }, trayLaunch(false))
    expect(atRest.status).toBe('not-running')
    expect(summarize(atRest)).toEqual([
      { name: 'linear', source: 'orca', status: 'not-started' },
      { name: 'postgres', source: 'orca', status: 'disabled' },
      { name: 'notion', source: 'orca', status: 'not-started' },
      { name: 'sentry', source: 'orca', status: 'not-started' }
    ])
    const running = await withKnownSessionMcpServers({ status: 'unsupported' }, trayLaunch(true))
    expect(running.status).toBe('ok')
    expect(summarize(running)).toEqual([
      { name: 'linear', source: 'orca', status: 'unreported' },
      { name: 'postgres', source: 'orca', status: 'disabled' },
      { name: 'notion', source: 'orca', status: 'unreported' },
      { name: 'sentry', source: 'orca', status: 'unreported' }
    ])

    const nonDirect = await deliverHostMcpServersBesideConfig(
      { record: { sessionId: 'agy-non-direct-1' }, toolServers: async () => tools },
      'antigravity',
      { env: { GEMINI_HOME: chatHome }, cwd: '/work/orca', directBridged: false }
    )
    expect(nonDirect.servers.map((server) => server.name)).toEqual([])
    expect(sessionHostMcpDelivered('agy-non-direct-1')).toEqual(
      new Set(['linear', 'notion', 'sentry', 'postgres'])
    )
  })

  it('protects OMP 19.4.3+ mcp.acpServers from host-list clobbering while letting bot tools win and keeping readOnly empty', async () => {
    const root = tempDir('omp-mcp-precedence-')
    const userDataPath = join(root, 'orca-data')
    const hostFolder = await hostList(join(userDataPath, 'mcp-servers'))
    const ompAgentDir = join(root, 'omp-agent')
    const cwd = join(root, 'workspace')
    const botHome = join(root, 'bot-home')
    mkdirSync(ompAgentDir, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    mkdirSync(botHome, { recursive: true })
    setAppEnvironment({
      getPath: () => userDataPath,
      getAppPath: () => userDataPath,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      getCliLauncherPath: () => null,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    initOrcaProfilePaths()

    // `linear` (with cwd) and `notion` are listed in `mcp.acpServers`; `own-extra` is forwarded.
    writeFileSync(
      join(ompAgentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          linear: { command: 'node', args: ['omp-linear.js'], cwd: '/omp/linear' },
          notion: { command: 'node', args: ['omp-notion.js'] },
          'own-extra': { command: 'node', args: ['omp-extra.js'] }
        }
      })
    )
    writeFileSync(
      join(ompAgentDir, 'config.yml'),
      ['mcp:', '  acpServers:', '    - linear', '    - notion'].join('\n')
    )

    const ompSpec = { agent: 'omp' as const, ownMcpServers: readOmpMcpServers }
    const launchEnv = { PI_CODING_AGENT_DIR: ompAgentDir }

    // 1. Regular session: host-list `linear` & `notion` are skipped (`also`), not clobbering OMP's native ones.
    const { tools: hostTools } = await sessionMcpLaunchTools(
      null,
      session('omp', 'repo-1::/work/orca'),
      cwd,
      { relay, hostFolder }
    )
    const regularMcp = await loadAcpLaunchMcpInputs(
      ompSpec,
      {
        readOnly: null,
        record: { sessionId: 'omp-regular-1' },
        toolServers: async () => hostTools
      },
      { cwd, env: launchEnv, envToDelete: [], inherited: {}, launchedVersion: '19.4.3' }
    )
    const regularResolved = await resolveAcpLaunchMcpServers(ompSpec, userDataPath, regularMcp, {
      cwd,
      env: launchEnv,
      envToDelete: [],
      inherited: {}
    })
    expect(regularResolved.mcpServers.map((server) => server.name)).toEqual([
      'postgres',
      'sentry',
      'own-extra'
    ])
    expect(regularResolved.orcaMcpServerNames).toEqual(['postgres', 'sentry'])
    expect(sessionHostMcpDelivered('omp-regular-1')).toEqual(new Set(['postgres', 'sentry']))

    // Removing `linear` (which has cwd) from `mcp.acpServers` lets host `linear` through and changes `toolsKey`.
    writeFileSync(
      join(ompAgentDir, 'config.yml'),
      ['mcp:', '  acpServers:', '    - notion'].join('\n')
    )
    const afterRemoveMcp = await loadAcpLaunchMcpInputs(
      ompSpec,
      {
        readOnly: null,
        record: { sessionId: 'omp-regular-2' },
        toolServers: async () => hostTools
      },
      { cwd, env: launchEnv, envToDelete: [], inherited: {}, launchedVersion: '19.4.3' }
    )
    const afterRemoveResolved = await resolveAcpLaunchMcpServers(
      ompSpec,
      userDataPath,
      afterRemoveMcp,
      { cwd, env: launchEnv, envToDelete: [], inherited: {} }
    )
    expect(afterRemoveResolved.orcaMcpServerNames).toEqual(['linear', 'postgres', 'sentry'])
    expect(afterRemoveResolved.toolsKey).not.toBe(regularResolved.toolsKey)

    // Restore both `linear` and `notion` in `mcp.acpServers`.
    writeFileSync(
      join(ompAgentDir, 'config.yml'),
      ['mcp:', '  acpServers:', '    - linear', '    - notion'].join('\n')
    )

    // 2. Bot session: a bot's own tool named `linear` still wins via `mcpServers` even though `linear` is in `mcp.acpServers`.
    await writeBotToolServers(botHome, [{ name: 'linear', command: 'npx', args: ['bot-linear'] }])
    const bot = makeTestBot({ id: 'bot-omp-1', hostMcpServers: true })
    const { tools: botTools } = await sessionMcpLaunchTools(
      bot,
      session('omp', 'repo-1::/work/orca'),
      botHome,
      { relay, hostFolder }
    )
    const botMcp = await loadAcpLaunchMcpInputs(
      ompSpec,
      {
        readOnly: null,
        record: { sessionId: 'omp-bot-1' },
        toolServers: async () => botTools
      },
      { cwd, env: launchEnv, envToDelete: [], inherited: {}, launchedVersion: '19.4.3' }
    )
    const botResolved = await resolveAcpLaunchMcpServers(ompSpec, userDataPath, botMcp, {
      cwd,
      env: launchEnv,
      envToDelete: [],
      inherited: {}
    })
    expect(botResolved.mcpServers.map((server) => server.name)).toEqual([
      'linear',
      'postgres',
      'sentry',
      'own-extra'
    ])
    expect(botResolved.orcaMcpServerNames).toEqual(['linear', 'postgres', 'sentry'])

    // 3. Read-only session still sends no MCP servers.
    const readOnlyMcp = await loadAcpLaunchMcpInputs(
      ompSpec,
      {
        readOnly: 'reply-only',
        record: { sessionId: 'omp-ro-1' },
        toolServers: async () => SessionMcpTools.none
      },
      { cwd, env: launchEnv, envToDelete: [], inherited: {}, launchedVersion: '19.4.3' }
    )
    const readOnlyResolved = await resolveAcpLaunchMcpServers(ompSpec, userDataPath, readOnlyMcp, {
      cwd,
      env: launchEnv,
      envToDelete: [],
      inherited: {}
    })
    expect(readOnlyResolved.mcpServers).toEqual([])
    expect(readOnlyResolved.orcaMcpServerNames).toEqual([])

    // 4. At-rest `/mcp` tray also sees cwd-bearing `linear` and `notion` as OMP's own and suppresses host copies.
    const tray = await withKnownSessionMcpServers(
      { status: 'unsupported' },
      {
        sessionId: 'omp-regular-1',
        agent: 'omp',
        workspaceId: 'repo-1::/work/orca',
        cwd: async () => cwd,
        accountHome: { variable: 'PI_CODING_AGENT_DIR', path: ompAgentDir },
        running: false,
        manages: false
      }
    )
    expect(tray.status).toBe('not-running')
    expect(
      'servers' in tray ? tray.servers?.map(({ name, source }) => ({ name, source })) : undefined
    ).toEqual([
      { name: 'postgres', source: 'orca' },
      { name: 'sentry', source: 'orca' },
      { name: 'own-extra', source: null },
      { name: 'linear', source: null },
      { name: 'notion', source: null }
    ])
  })
})
