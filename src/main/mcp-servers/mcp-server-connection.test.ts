import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../bots/bot-tool-credentials'
import { botHomeFolder } from '../bots/bot-home'
import { changeBotToolEntries } from '../bots/bot-tools-file'
import { installFakeSealingStore } from '../bots/tool-relay/bot-tool-relay.test-fixtures'
import { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import { mcpServerConnection } from './mcp-server-connection'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
let relay: BotToolRelay

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('mcp-credentials-'))
  installFakeSealingStore()
  relay = new BotToolRelay((url, init) => fetch(url, init))
})
afterEach(() => {
  relay.close()
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('orca mcp connect for a bot', () => {
  it('never hands a command the bot’s relay key, only a key to the host list', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    const sentry = { name: 'sentry', url: 'https://sentry.example/mcp', credential: 'cred-sentry' }
    await changeBotToolEntries(hostFolder, () => [{ server: sentry, extras: { id: 'id-sentry' } }])
    const bot = makeTestBot({
      id: 'scout',
      name: 'Scout',
      folder: 'scout',
      folderWorkspaceId: 'scout-home',
      hostMcpServers: true
    })
    const runtime = {
      bots: { enabled: () => true, list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }
    const launch = await relay.grant('scout', { bot: botHomeFolder(bot), host: hostFolder })
    const keyOf = (connection: Awaited<ReturnType<typeof mcpServerConnection>>) =>
      'headers' in connection
        ? /^Bearer (\S+)$/.exec(connection.headers.authorization ?? '')?.[1]
        : undefined
    const callers = [
      // A command that dropped the bot's environment still names its home.
      { id: 'id-sentry', agent: 'claude', workspaceId: 'folder:scout-home' },
      { id: 'id-sentry', agent: 'claude', workspaceId: null, botToken: launch.identity }
    ]
    const keys: string[] = []
    for (const caller of callers) {
      const key = keyOf(await mcpServerConnection(runtime, caller, { relay, folder: hostFolder }))
      expect(key).toBeDefined()
      expect(key).not.toBe(launch.token)
      expect(relay.botOf(key!)).toBe('scout')
      expect(relay.kept.of(key!)?.folders).toEqual({ host: resolve(hostFolder) })
      keys.push(key!)
    }
    // The bot's own launches keep their reach, and a later launch never widens the host key.
    expect(relay.kept.of(launch.token)?.folders).toEqual({
      bot: resolve(botHomeFolder(bot)),
      host: resolve(hostFolder)
    })
    await relay.grant('scout', { bot: botHomeFolder(bot), host: hostFolder })
    expect(relay.kept.of(keys[0]!)?.folders).toEqual({ host: resolve(hostFolder) })
    await relay.revokeHostMcp('scout')
    expect(relay.kept.of(keys[0]!)?.folders).toEqual({})
    await relay.revoke('scout')
    expect(relay.kept.of(keys[0]!)).toBeUndefined()
  })

  it('leaves no key minted during a bot’s deletion once the deletion is committed', async () => {
    const hostFolder = tempDir('mcp-host-list-')
    const sentry = { name: 'sentry', url: 'https://sentry.example/mcp', credential: 'cred-sentry' }
    await changeBotToolEntries(hostFolder, () => [{ server: sentry, extras: { id: 'id-sentry' } }])
    const bot = makeTestBot({
      id: 'scout',
      name: 'Scout',
      folder: 'scout',
      folderWorkspaceId: 'scout-home',
      hostMcpServers: true
    })
    const runtime = {
      bots: { enabled: () => true, list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }
    await relay.grant('scout', { bot: botHomeFolder(bot), host: hostFolder })
    // The bot record stays listed until its revoke has finished.
    const revoking = relay.revoke('scout')
    const caller = { id: 'id-sentry', agent: 'claude', workspaceId: 'folder:scout-home' }
    const answer = await mcpServerConnection(runtime, caller, { relay, folder: hostFolder }).catch(
      (error: unknown) => error
    )
    await revoking
    // The record is gone now; the relay hears the deletion is committed.
    await relay.deleted('scout')
    const header = 'headers' in Object(answer) ? JSON.stringify(answer) : ''
    const key = /Bearer ([^"]+)/.exec(header)?.[1]
    expect(key === undefined || relay.kept.of(key) === undefined).toBe(true)
    await expect(relay.grant('scout', { host: hostFolder })).rejects.toThrow()
  })
})
