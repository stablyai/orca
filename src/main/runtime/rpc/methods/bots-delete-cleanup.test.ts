// A bot's deletion through its real handler: a key minted while the deletion runs ends once the
// record is gone, even when cleanup after that fails; a deletion that fails before then leaves the
// bot's next launches whole.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { _resetSecretStoreForTests } from '../../../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../../../bots/bot-tool-credentials'
import { changeBotToolEntries } from '../../../bots/bot-tools-file'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { installFakeSealingStore } from '../../../bots/tool-relay/bot-tool-relay.test-fixtures'
import { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { mcpServerConnection } from '../../../mcp-servers/mcp-server-connection'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { deleteBotHandler } from './bots-delete-cleanup'

// The handler's other cleanup has its own tests; here only the relay's part runs for real.
vi.mock('./bots-tools', async (importOriginal) => {
  const { botToolRelay: relay } = await import('../../../bots/tool-relay/bot-tool-relay')
  return {
    ...(await importOriginal<object>()),
    // As the real one ends with: the bot's keys stop before its record goes.
    forgetDeletedBotTools: async (_runtime: unknown, bot: Bot) => relay.revoke(bot.id)
  }
})
vi.mock('./bots-composio', () => ({
  composioBotsOf: () => ({ willDelete: async () => {}, forget: async () => {} })
}))
vi.mock('./bots-home-release', () => ({ releaseDeletedBotLinks: () => {} }))
vi.mock('./orchestration/messaging/bot-request-outcome', () => ({
  dropUnreadBotRequests: async () => {}
}))
vi.mock('../../repositories/folder-workspace-deletion', () => ({
  refuseUnsavedFolderDrafts: () => {}
}))
vi.mock('../../../composio/composio-setup-homes', () => ({
  composioSetupHomes: () => ({ forget: async () => {} })
}))
vi.mock('../../../google/google-setup-runs', () => ({
  googleSetupRuns: () => ({ forget: () => {} })
}))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))
vi.mock('../../orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  readAgentSessionRecordStore: () => null
}))

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('delete-credentials-'))
  installFakeSealingStore()
})
afterEach(() => {
  botToolRelay.close()
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A runtime listing one bot, whose record removal is `remove`. */
function runtimeWith(bot: Bot, remove: (listed: { bots: Bot[] }) => Promise<{ deleted: boolean }>) {
  const listed = { bots: [bot] }
  const runtime = {
    bots: {
      enabled: () => true,
      list: () => listed.bots,
      delete: () => remove(listed)
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    requireStore: () => ({}),
    getExistingOrchestrationDb: () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reaches only the members above once its other cleanup is stubbed.
  return { runtime: runtime as unknown as OrcaRuntimeService, inner: runtime }
}

describe('deleting a bot', () => {
  it('ends a key minted while it ran once the record is gone, though cleanup after it failed', async () => {
    const hostFolder = tempDir('delete-host-list-')
    const sentry = { name: 'sentry', url: 'https://sentry.example/mcp', credential: 'cred-sentry' }
    await changeBotToolEntries(hostFolder, () => [{ server: sentry, extras: { id: 'id-sentry' } }])
    const bot = makeTestBot({
      id: 'scout',
      name: 'Scout',
      folder: 'scout',
      folderWorkspaceId: 'scout-home',
      hostMcpServers: true
    })
    let minted: string | undefined
    const { runtime, inner } = runtimeWith(bot, async (listed) => {
      // After the first revoke and while the record is still listed, a command connects.
      const caller = { id: 'id-sentry', agent: 'claude', workspaceId: 'folder:scout-home' }
      const answer = await mcpServerConnection(inner, caller, {
        relay: botToolRelay,
        folder: hostFolder
      })
      minted =
        'headers' in answer
          ? /^Bearer (\S+)$/.exec(answer.headers.authorization ?? '')?.[1]
          : undefined
      listed.bots = []
      throw new Error('cleanup after the record went failed')
    })
    await expect(deleteBotHandler({ botId: 'scout' }, runtime)).rejects.toThrow('cleanup')
    expect(minted).toBeDefined()
    expect(botToolRelay.kept.of(minted!)).toBeUndefined()
    await expect(botToolRelay.grant('scout', { host: hostFolder })).rejects.toThrow()
  })

  it('leaves a later launch’s kept keys to its daemon when it failed before the record went', async () => {
    const folder = tempDir('delete-bot-home-')
    const bot = makeTestBot({ id: 'keeper', name: 'Keeper', folder: 'keeper' })
    const { runtime } = runtimeWith(bot, async () => {
      throw new Error('the bot home could not be removed')
    })
    await expect(deleteBotHandler({ botId: 'keeper' }, runtime)).rejects.toThrow('bot home')
    // Still listed, the bot launches again, and a daemon start hands its kept grant back.
    const fresh = await botToolRelay.grant('keeper', { bot: folder })
    const client = new DaemonClient({ socketPath: '/nowhere.sock', tokenPath: '/nowhere.token' })
    const request = vi.spyOn(client, 'request').mockResolvedValue(undefined)
    botToolRelay.kept.adopt(client, [
      {
        relayId: 'r-1',
        chatKey: 'chat-1',
        grants: [
          {
            owner: 'keeper',
            token: fresh.token,
            folders: { bot: folder },
            identity: fresh.identity
          }
        ]
      }
    ])
    expect(request).not.toHaveBeenCalledWith(
      'toolRelayFrontRevoke',
      expect.anything(),
      expect.anything()
    )
    expect(botToolRelay.botOf(fresh.identity)).toBe('keeper')
  })
})
