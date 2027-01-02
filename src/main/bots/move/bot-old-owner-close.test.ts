import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { GoogleConnect } from '../../google/google-connect'
import { installGoogleConnect } from '../../google/google-connect-slot'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  changeBotToolCredentials,
  newBotToolCredentialId,
  readBotToolCredential,
  useBotToolCredentialsRoot
} from '../tools/bot-tool-credentials'
import { changeBotToolServers, readBotToolServers } from '../tools/bot-tools-file'
import { botHomeFolder } from '../workspaces/bot-home'
import { closeBotForOldOwner, closeForOldOwner } from './bot-old-owner-close'

const gone = vi.hoisted(() => ({ linear: vi.fn(), jira: vi.fn(), bitbucket: vi.fn() }))
vi.mock('../../linear/accounts/linear-account-client', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  disconnect: gone.linear
}))
vi.mock('../../jira/client', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  disconnect: gone.jira
}))
vi.mock('../../bitbucket/credential-connection', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  disconnectBitbucket: gone.bitbucket
}))

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-old-owner-close-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  useBotToolCredentialsRoot(join(root, 'tool-credentials'))
})
afterEach(async () => {
  installGoogleConnect(null)
  useBotToolCredentialsRoot(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

const OLD = { accountId: 'maya', name: 'Maya Lind', orgId: 'org_acme', moveId: 'move-1', at: 1_000 }

async function office() {
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const runtime = new OrcaRuntimeService(store)
  const { bots } = runtime.parts
  const bot = await bots.records.create({ name: 'Scout', agent: 'claude' })
  const set = vi.fn(async () => {})
  bots.botTeamEveryone = { set, view: vi.fn(), offers: vi.fn(), answered: vi.fn() }
  const now = () => bots.records.list().find(({ id }) => id === bot.id)!
  return { runtime, bots, bot, folder: botHomeFolder(bot), set, now }
}

// The new owner would read the old one's mail, or change things in their name.
it('leaves the new owner none of the sign-ins and keys the bot had, and its tools', async () => {
  const { runtime, bots, bot, folder, set, now } = await office()
  await bots.records.update(bot.id, () => ({
    google: true,
    googleAccounts: ['maya@acme.example'],
    hostMcpServers: true
  }))
  const credential = newBotToolCredentialId()
  const url = 'https://tools.example/mcp'
  await changeBotToolServers(folder, () => [
    { name: 'notes', url, credential },
    { name: 'files', command: 'files-server', args: ['--all'], env: { FILES_KEY: 'mayas-key' } }
  ])
  changeBotToolCredentials(
    folder,
    new Map([[credential, { url, headers: { authorization: 'mayas-token' } }]])
  )
  expect(readBotToolCredential(folder, credential)?.headers.authorization).toBe('mayas-token')

  await closeBotForOldOwner(runtime, bot.id, OLD, 'lea')
  const closed = async () => {
    expect(readBotToolCredential(folder, credential)).toBeNull()
    expect(await readBotToolServers(folder)).toEqual([
      { name: 'notes', url, credential },
      { name: 'files', command: 'files-server', args: ['--all'] }
    ])
    expect(now()).toMatchObject({ google: false, googleAccounts: [], hostMcpServers: false })
  }
  await closed()
  expect(set).toHaveBeenCalledWith(bot.id, { orgId: 'org_acme', ownerId: 'lea' }, true)
  await closeBotForOldOwner(runtime, bot.id, OLD, 'lea')
  await closed()
})

it('keeps the bot’s team under its key, as the new owner’s', async () => {
  const { runtime, bots, bot, set } = await office()
  const { shareRoles } = bots.records
  const team = {
    orgId: 'org_acme',
    ownerId: 'maya',
    teamName: 'Acme',
    key: 'f2a0b7de-41f0-4a5e-9a53-52c1a0b2cb11',
    readAt: 5,
    notOnItSince: 6,
    people: []
  }
  await shareRoles.saveTeams(new Map([[bot.id, team]]))
  await closeBotForOldOwner(runtime, bot.id, OLD, 'lea')
  const { notOnItSince: _since, ...rest } = team
  expect(shareRoles.teamOf(bot.id)).toEqual({ ...rest, ownerId: 'lea' })
  expect(set).not.toHaveBeenCalled()
})

it('disconnects what was connected on the computer until the new owner said yes, not after', async () => {
  const { runtime } = await office()
  const accounts = [
    { email: 'maya@acme.example', connectedAt: 900 },
    { email: 'unreadable@acme.example', connectedAt: 0 },
    { email: 'lea@acme.example', connectedAt: 1_100 }
  ]
  const disconnect = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closing uses only these two.
  installGoogleConnect({ accounts: async () => accounts, disconnect } as unknown as GoogleConnect)
  await closeForOldOwner(runtime, OLD)
  expect(disconnect.mock.calls).toEqual([
    ['maya@acme.example', false],
    ['unreadable@acme.example', false]
  ])
  for (const service of Object.values(gone)) {
    expect(service).toHaveBeenCalledOnce()
  }
})
