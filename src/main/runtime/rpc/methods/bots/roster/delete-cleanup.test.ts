// A bot's deletion through its real handler: a key minted while the deletion runs ends once the
// record is gone, even when cleanup after that fails; a deletion that fails before then leaves the
// bot's next launches whole.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../shared/bots/core/bot.test-fixture'
import { _resetSecretStoreForTests } from '../../../../../../shared/secure-storage/secret-store'
import { useBotToolCredentialsRoot } from '../../../../../bots/tools/bot-tool-credentials'
import { changeBotToolEntries } from '../../../../../bots/tools/bot-tools-file'
import { botToolRelay } from '../../../../../bots/tool-relay/bot-tool-relay'
import { installFakeSealingStore } from '../../../../../bots/tool-relay/bot-tool-relay.test-fixtures'
import { DaemonClient } from '../../../../../daemon/transport/client/daemon-client'
import { mcpServerConnection } from '../../../../../mcp-servers/mcp-server-connection'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { deleteBotHandler } from './delete-cleanup'

// The real `forgetDeletedBotTools` runs; only what would remove a bot's files or call a provider is stubbed.
vi.mock('../../../../../bots/tools/bot-tools-removal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgetBotTools: async () => {}
}))
vi.mock('../../../../../bots/tool-oauth/bot-tool-oauth-revoke', () => ({
  revokeBotToolSignIns: () => {}
}))
vi.mock('../composio/bots-composio', () => ({
  composioBotsOf: () => ({ willDelete: async () => {}, forget: async () => {} })
}))
vi.mock('./home-release', () => ({ releaseDeletedBotLinks: () => {} }))
vi.mock('../../orchestration/messaging/bot-request-outcome', () => ({
  dropUnreadBotRequests: async () => {}
}))
vi.mock('../../../../repositories/folder-workspace-deletion', () => ({
  refuseUnsavedFolderDrafts: () => {}
}))
vi.mock('../../../../../composio/composio-setup-homes', () => ({
  composioSetupHomes: () => ({ forget: async () => {} })
}))
vi.mock('../../../../../google/google-setup-runs', () => ({
  googleSetupRuns: () => ({ forget: () => {} })
}))
vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => null
  })
)
vi.mock('../../../../orchestration/addressing/session-lineage/structured-session-lineage', () => ({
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

/** A daemon start that hands `grants` back to this run's relay. */
function handBack(grants: { owner: string; token: string; identity: string; folder: string }[]) {
  const client = new DaemonClient({ socketPath: '/nowhere.sock', tokenPath: '/nowhere.token' })
  vi.spyOn(client, 'request').mockResolvedValue(undefined)
  botToolRelay.kept.adopt(client, [
    {
      relayId: 'r-1',
      chatKey: 'chat-1',
      grants: grants.map(({ folder, ...grant }) => ({ ...grant, folders: { bot: folder } }))
    }
  ])
}

describe('deleting a bot', () => {
  it('leaves no key minted after its first revoke usable once the record is gone, while cleanup still runs', async () => {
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
    let usableOnceGone: boolean | undefined
    const { runtime, inner } = runtimeWith(bot, async (listed) => {
      // After the first revoke and while the record is still listed, a command connects.
      const caller = { id: 'id-sentry', agent: 'claude', workspaceId: 'folder:scout-home' }
      const answer = await mcpServerConnection(inner, caller, {
        relay: botToolRelay,
        folder: hostFolder
      }).catch(() => null)
      const minted =
        answer && 'headers' in answer
          ? /^Bearer (\S+)$/.exec(answer.headers.authorization ?? '')?.[1]
          : undefined
      listed.bots = []
      // The record is gone; saving the list and later cleanup are still under way.
      usableOnceGone = minted !== undefined && botToolRelay.kept.of(minted) !== undefined
      throw new Error('cleanup after the record went failed')
    })
    await expect(deleteBotHandler({ botId: 'scout' }, runtime)).rejects.toThrow('cleanup')
    expect(usableOnceGone).toBe(false)
    await expect(botToolRelay.grant('scout', { host: hostFolder })).rejects.toThrow()
  })

  it('never takes back a key its first revoke ended, though the deletion then failed', async () => {
    const folder = tempDir('delete-bot-home-')
    const bot = makeTestBot({ id: 'keeper', name: 'Keeper', folder: 'keeper' })
    const before = await botToolRelay.grant('keeper', { bot: folder })
    const { runtime } = runtimeWith(bot, async () => {
      throw new Error('the bot home could not be removed')
    })
    await expect(deleteBotHandler({ botId: 'keeper' }, runtime)).rejects.toThrow('bot home')
    // A daemon start that missed the revoke hands the ended key back on its next serve.
    handBack([{ owner: 'keeper', token: before.token, identity: before.identity, folder }])
    expect(botToolRelay.kept.of(before.token)).toBeUndefined()
    expect(botToolRelay.botOf(before.identity)).toBeNull()
  })

  it('leaves a bot whose deletion failed its other kept keys and its next launches', async () => {
    const folder = tempDir('delete-bot-home-')
    const bot = makeTestBot({ id: 'keeper', name: 'Keeper', folder: 'keeper' })
    const { runtime } = runtimeWith(bot, async () => {
      throw new Error('the bot home could not be removed')
    })
    await expect(deleteBotHandler({ botId: 'keeper' }, runtime)).rejects.toThrow('bot home')
    // A key a daemon start kept from the bot's earlier run, which this run never handed out.
    handBack([{ owner: 'keeper', token: 'kept-relay-key', identity: 'kept-identity-key', folder }])
    expect(botToolRelay.kept.of('kept-relay-key')?.owner).toBe('keeper')
    expect(botToolRelay.botOf('kept-identity-key')).toBe('keeper')
    await expect(botToolRelay.grant('keeper', { bot: folder })).resolves.toBeDefined()
  })
})
