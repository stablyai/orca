import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  getProfileUserDataPath,
  initOrcaProfilePaths
} from '../../orca-profiles/profile-storage-paths'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botToolsHome } from '../../runtime/rpc/methods/bots/tools/bots-tools'
import {
  changeBotToolCredentials,
  newBotToolCredentialId,
  readBotToolCredential,
  useBotToolCredentialsRoot
} from '../tools/bot-tool-credentials'
import { changeBotToolServers, readBotToolServers } from '../tools/bot-tools-file'
import { removeBotTool } from '../tools/bot-tools-removal'
import { botHomeFolder } from '../workspaces/bot-home'
import { composioUserOfBot } from '#shared/composio/composio-apps'
import { saveComposioKey } from '../../composio/composio-key-store'
import { removeWebhookCallFiles, webhookCallFileIn } from '../../webhooks/webhook-call-file'
import { setMainHttpClient } from '../../network/http-client'
import { readGhSignIn } from '../connectors/bot-local-sign-ins'
import { closeForOldOwner } from './bot-old-owner-close'

const gh: { login: string | null } = vi.hoisted(() => ({ login: null }))
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  ghExecFileAsync: async ([what]: string[]) => {
    if (gh.login === null) {
      throw Object.assign(new Error('gh'), { stderr: 'You are not logged in' })
    }
    return { stdout: what === 'auth' ? `token-${gh.login}` : gh.login, stderr: '' }
  }
}))
type Cli = { code: number; fails?: string; stderr: string; missing: boolean; ran: string[] }
const cli: Cli = vi.hoisted(() => ({ code: 0, stderr: '', missing: false, ran: [] }))
vi.mock('../tools/bot-tools-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  runBotToolsCli: async (_cli: unknown, args: string[]) => {
    if (cli.missing) {
      throw Object.assign(new Error('spawn'), { code: 'ENOENT' })
    }
    cli.ran.push(args.slice(0, 3).join(' '))
    const code = cli.code || (args[2] === cli.fails ? 1 : 0)
    return { code, signal: null, stdout: '', stderr: cli.stderr, timedOut: false }
  }
}))

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-old-owner-close-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('GH_TOKEN', '')
  vi.stubEnv('GITHUB_TOKEN', '')
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  useBotToolCredentialsRoot(join(root, 'tool-credentials'))
})
afterEach(async () => {
  useBotToolCredentialsRoot(null)
  setMainHttpClient(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

const OLD = { orgId: 'org_acme', orgName: 'Acme', to: 'lea' }

async function office() {
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const rest = (botId: string) =>
    store.parts.bots.saveBotOfferRow('botOldOwner', botId, {
      ...OLD,
      accountId: 'maya',
      name: 'Maya Lind',
      named: true,
      moveId: '7f9c6c1e-52d0-4a3c-9d35-0e6a1d0f2b11',
      phase: 'given'
    })
  const runtime = new OrcaRuntimeService(store)
  const { bots } = runtime.parts
  const bot = await bots.records.create({ name: 'Scout', agent: 'claude' })
  const set = vi.fn(async () => {})
  bots.botTeamEveryone = {
    set,
    view: vi.fn(),
    offers: vi.fn(),
    ownTeam: () => null,
    answered: vi.fn()
  }
  const now = () => bots.records.list().find(({ id }) => id === bot.id)!
  return { store, runtime, bots, bot, folder: botHomeFolder(bot), set, now, rest }
}

// The new owner would read the old one's mail, or change things in their name.
it('leaves the new owner none of the sign-ins and keys the bot had', async () => {
  const { store, runtime, bots, bot, folder, set, now } = await office()
  await bots.records.update(bot.id, () => ({
    google: true,
    googleAccounts: ['maya@acme.example'],
    hostMcpServers: true,
    pastOwners: [{ accountId: 'maya', name: 'Maya Lind', until: 1 }]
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

  // Read a moment before somebody signed in.
  gh.login = null
  expect(await readGhSignIn()).toBe('signed-out')
  gh.login = 'maya-gh'
  const call = webhookCallFileIn(folder, 'call_aaaaaaaaaaaaaaaaaaaa')
  mkdirSync(dirname(call), { recursive: true })
  writeFileSync(call, 'sent to maya')
  const part = `${call}.4711.1700000000000.0a1b2c3d.tmp`
  writeFileSync(part, 'sent to')
  const summary = join(dirname(call), 'summary.md')
  writeFileSync(summary, 'what Scout made of it')
  const link = (source: 'slack' | 'telegram') => ({
    source,
    externalId: 'T1:C1:1',
    sessionId: 'chat',
    paneKey: 'chat:chat',
    agent: 'claude' as const,
    bot: { kind: 'bot' as const, botId: bot.id },
    createdAt: 1
  })
  store.updateFolderWorkspace(bot.folderWorkspaceId, {
    externalConversations: [link('slack'), link('telegram')]
  })
  const rule = (botId: string) =>
    store.createAutomation({
      name: 'Deploys',
      prompt: 'Say what changed.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: bot.folderWorkspaceId,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: 1,
      bot: { botId, runsIn: 'chat', resultsTo: 'chat' }
    })
  const mine = rule(bot.id)
  const ran = (automation: typeof mine, source: 'webhook' | 'slack') =>
    store.parts.automations.createAutomationRun(automation, 1, 'event', {
      triggerId: source,
      source,
      event: source === 'slack' ? 'message' : 'call',
      key: `${automation.id}-${source}`,
      occurredAt: 1,
      text: `${source} words`
    })
  ran(mine, 'webhook')
  ran(mine, 'slack')
  store.parts.automations.createAutomationRun(mine, 2, 'manual')
  const ledger = await bots.records.create({ name: 'Ledger', agent: 'claude' })
  ran(rule(ledger.id), 'webhook')
  await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
  const closed = async () => {
    const left = store.getAutomationRunsSnapshot()
    const words = left.map(({ automationId, event }) => [automationId === mine.id, event?.text])
    expect(words).toHaveLength(3)
    expect(words).toEqual(
      expect.arrayContaining([
        [true, 'slack words'],
        [true, undefined],
        [false, 'webhook words']
      ])
    )
    expect(store.listAutomations()).toHaveLength(2)
    expect([call, part, summary].map((path) => existsSync(path))).toEqual([false, false, true])
    const home = store.getFolderWorkspaces().find(({ id }) => id === bot.folderWorkspaceId)
    expect(home?.externalConversations).toMatchObject([{ source: 'slack' }])
    expect(readBotToolCredential(folder, credential)).toBeNull()
    expect(await readBotToolServers(folder)).toEqual([])
    expect(now()).toMatchObject({ google: false, googleAccounts: [], hostMcpServers: false })
  }
  await closed()
  expect(set).toHaveBeenCalledWith(bot.id, { orgId: 'org_acme', ownerId: 'lea' }, true, 'Acme')
  // Once more after a cut, when somebody else may be signed in to gh.
  gh.login = 'lea-gh'
  await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
  await closed()
  expect(now().pastOwners?.[0]?.gh).toBe('maya-gh')
})

// The CLI keeps a sign-in by a tool's name and address, and only the bot's entry says which that is.
it.each(['codex', 'claude'] as const)(
  'keeps a tool of the bot until %s is signed out of it',
  async (agent) => {
    const { runtime, bots, bot, folder } = await office()
    await bots.records.update(bot.id, () => ({ agent }))
    const tool = { name: 'notes', url: 'https://tools.example/mcp' }
    const close = async () => {
      mkdirSync(join(getProfileUserDataPath(), 'bot-tool-sign-in', bot.id), { recursive: true })
      await changeBotToolServers(folder, () => [tool])
      cli.ran = []
      await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
      expect(await readBotToolServers(folder)).toEqual([])
      return cli.ran[0]
    }
    cli.code = 1
    await expect(close()).rejects.toThrow('notes')
    expect(await readBotToolServers(folder)).toEqual([tool])
    // One it doesn't know, or that isn't installed, holds nothing that keeps the bot at rest.
    cli.stderr = 'No MCP server named "notes".'
    expect(await close()).toBe('mcp logout notes')
    cli.missing = true
    expect(await close()).toBeUndefined()
    Object.assign(cli, { code: 0, stderr: '', missing: false })
    expect(await close()).toBe('mcp logout notes')
  }
)

// A change that began before would take away what says which sign-in is still open, or bring one of the old owner's.
it('lets nobody else write its tools, and clears Claude’s folder only after all sign-outs', async () => {
  const { runtime, bot, folder, rest } = await office()
  const url = 'https://tools.example/mcp'
  const tools = [
    { name: 'notes', url },
    { name: 'wiki', url: `${url}/wiki` }
  ]
  await changeBotToolServers(folder, () => tools)
  mkdirSync(join(getProfileUserDataPath(), 'bot-tool-sign-in', bot.id), { recursive: true })
  rest(bot.id)
  Object.assign(cli, { ran: [], fails: 'wiki' })
  await expect(closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)).rejects.toThrow(
    'wiki'
  )
  expect(cli.ran).toEqual(['mcp logout notes', 'mcp logout wiki'])
  await expect(changeBotToolServers(folder, () => [])).rejects.toThrow('unavailable')
  // A removal by hand that began before.
  const home = await botToolsHome(runtime, bot)
  await expect(removeBotTool(home, 'wiki')).rejects.toThrow('unavailable')
  expect(cli.ran).not.toContain('mcp remove --scope')
  expect(await readBotToolServers(folder)).toEqual(tools)
  cli.fails = undefined
  await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
  expect(await readBotToolServers(folder)).toEqual([])
})

it('ends the bot’s own connections at Composio, whose user stays the same, and no other bot’s', async () => {
  const { runtime, bots, bot } = await office()
  const other = await bots.records.create({ name: 'Ledger', agent: 'claude' })
  const gone: string[] = []
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (init?.method === 'DELETE') {
      gone.push(url.pathname.split('/').at(-1)!)
      return Response.json({})
    }
    const user = url.searchParams.get('user_ids')
    const isTrigger = url.pathname.includes('trigger')
    const item = isTrigger
      ? { id: `trigger-${user}`, trigger_name: 'GMAIL_NEW' }
      : { id: `mail-${user}`, status: 'ACTIVE', toolkit: { slug: 'gmail' } }
    return Response.json({ items: [item] })
  })
  setMainHttpClient({ fetch, proxySession: () => null })
  await saveComposioKey('mayas-key')
  await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
  expect(gone).toEqual([
    `trigger-${composioUserOfBot(bot.id)}`,
    `mail-${composioUserOfBot(bot.id)}`
  ])
  expect(gone.join()).not.toContain(other.id)
  // A failure keeps the bot at rest until it is done.
  fetch.mockImplementation(async () => Response.json({}, { status: 500 }))
  await expect(closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)).rejects.toThrow()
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
    people: [
      { accountId: 'lea', role: 'admin' as const },
      { accountId: 'sam', role: 'member' as const }
    ]
  }
  await shareRoles.saveTeams(new Map([[bot.id, team]]))
  await closeForOldOwner(runtime, bot.id, OLD, removeWebhookCallFiles)
  const { notOnItSince: _since, ...rest } = team
  expect(shareRoles.teamOf(bot.id)).toEqual({
    ...rest,
    ownerId: 'lea',
    people: [{ accountId: 'sam', role: 'member' }]
  })
  expect(set).not.toHaveBeenCalled()
})
