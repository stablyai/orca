import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../bots/tools/bot-tool-credentials'
import { changeBotToolEntries } from '../bots/tools/bot-tools-file'
import { setMcpUseInAllBots } from './mcp-host-list'
import { mcpServerConnection } from './mcp-server-connection'
import { sessionMcpLaunchTools } from './session-mcp-launch'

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

const session = (provider: string, workspaceId: string) => ({
  provider,
  location: { workspaceId }
})

describe('the MCP servers a chat launches with', () => {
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
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          records: { enabled: () => true, list: () => [botA, botB] }
        },
        catalog: { listRepos: () => [] }
      }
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

  it('honors host useInAllBots default for unset bots while letting per-bot overrides win', async () => {
    const hostFolder = tempDir('mcp-host-default-')
    await changeBotToolEntries(hostFolder, () => [
      {
        server: { name: 'shared-mcp', command: 'npx', args: ['shared-mcp'] },
        extras: { id: 'id-shared-1', workspaces: { later: true, on: [], off: [] } }
      }
    ])

    // Default off: unset bot gets nothing, explicit true gets host servers, explicit false gets nothing.
    const unsetOff = await sessionMcpLaunchTools(
      { id: 'bot-unset', hostMcpServers: undefined },
      session('claude', 'folder:unset'),
      tempDir('bot-unset-home-'),
      { relay, hostFolder }
    )
    expect(unsetOff.tools.servers).toEqual([])

    const explicitOnWhenDefaultOff = await sessionMcpLaunchTools(
      { id: 'bot-on', hostMcpServers: true },
      session('claude', 'folder:on'),
      tempDir('bot-on-home-'),
      { relay, hostFolder }
    )
    expect(explicitOnWhenDefaultOff.tools.servers.map((server) => server.name)).toEqual([
      'shared-mcp'
    ])

    // Turn host default ON: unset bots (existing and newly created) get host servers; explicit false still stays off.
    await setMcpUseInAllBots(true, hostFolder)

    const unsetOn = await sessionMcpLaunchTools(
      { id: 'bot-unset', hostMcpServers: undefined },
      session('claude', 'folder:unset'),
      tempDir('bot-unset-home-2-'),
      { relay, hostFolder }
    )
    expect(unsetOn.tools.servers.map((server) => server.name)).toEqual(['shared-mcp'])

    const explicitOffWhenDefaultOn = await sessionMcpLaunchTools(
      { id: 'bot-off', hostMcpServers: false },
      session('claude', 'folder:off'),
      tempDir('bot-off-home-'),
      { relay, hostFolder }
    )
    expect(explicitOffWhenDefaultOn.tools.servers).toEqual([])

    const botUnset = makeTestBot({
      id: 'bot-unset',
      name: 'Unset',
      folder: 'unset',
      folderWorkspaceId: 'unset',
      hostMcpServers: undefined
    })
    const botOff = makeTestBot({
      id: 'bot-off',
      name: 'OptOut',
      folder: 'off',
      folderWorkspaceId: 'off',
      hostMcpServers: false
    })
    const runtime = {
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          records: { enabled: () => true, list: () => [botUnset, botOff] }
        },
        catalog: { listRepos: () => [] }
      }
    }
    const tokenRelay = {
      ...relay,
      botOf: (token: string) =>
        token === 'token-unset' ? 'bot-unset' : token === 'token-off' ? 'bot-off' : null
    }

    expect(
      await mcpServerConnection(
        runtime,
        {
          id: 'id-shared-1',
          agent: 'claude',
          workspaceId: 'folder:unset',
          botToken: 'token-unset'
        },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).toEqual({ on: true, command: 'npx', args: ['shared-mcp'], env: {} })

    await expect(
      mcpServerConnection(
        runtime,
        { id: 'id-shared-1', agent: 'claude', workspaceId: 'folder:off', botToken: 'token-off' },
        { relay: tokenRelay, folder: hostFolder }
      )
    ).rejects.toThrow('OptOut doesn’t use this host’s MCP servers.')
  })
})
