import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../bots/bot-tool-credentials'
import { changeBotToolEntries, writeBotToolServers } from '../bots/bot-tools-file'
import { setMcpServerAgentEnabled } from './mcp-host-list'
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
    // The bot's folder is named nowhere, so it follows `later`: repo-1-only postgres is excluded.
    expect(opted.tools.servers.map((server) => server.name)).toEqual(['notion', 'linear', 'sentry'])
    expect(opted.tools.servers[0]).toEqual(own)
    expect(opted.tools.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'the-token' })
  })

  it('scopes the host list to the bot’s own folder, not only the later default', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    const onlyBot = { name: 'only-bot', command: 'npx', args: ['only-bot-mcp'] }
    const notBot = { name: 'not-bot', command: 'npx', args: ['not-bot-mcp'] }
    await changeBotToolEntries(hostFolder, () => [
      {
        server: onlyBot,
        extras: { id: 'id-only-bot', workspaces: { later: false, on: ['folder:h'], off: [] } }
      },
      {
        server: notBot,
        extras: { id: 'id-not-bot', workspaces: { later: true, on: [], off: ['folder:h'] } }
      }
    ])

    const { tools } = await sessionMcpLaunchTools(
      { id: 'scout', hostMcpServers: true },
      session('claude', 'folder:h'),
      tempDir('bot-home-'),
      { relay, hostFolder }
    )

    expect(tools.servers.map((server) => server.name)).toEqual(['only-bot'])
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
