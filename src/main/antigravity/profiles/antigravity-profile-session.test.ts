import {
  resolveStructuredAgentSessionAdoptionForCreate,
  structuredAgentSessionAdoptAttach
} from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { reserveRequestFor } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { applyAgentSessionReservation } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import { prepareAcpLaunch } from '../../acp/launch/acp-structured-launch-preparation'
import { settleAcpSessionMigration } from '../../acp/launch/acp-session-store-migration'
import { createChatFileCleanup } from '../../native-chat/chat-files/chat-file-cleanup'
import * as dirs from '../../../shared/open-directory'
import * as stranded from '../agy-stranded-login'
import * as credentials from '../../credentials/integration-credential-file'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acpChatHomeNow } from '../../acp/launch/acp-launch-home-before-first-turn'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import * as paths from '../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { resolveAntigravityBrainDir } from '../antigravity-brain-paths'
import { prepareAntigravitySlotResumeForTerminal } from '../antigravity-session-slot-lookup'
import {
  ANTIGRAVITY_TRANSCRIPT_IMPORT,
  findAntigravitySessionTranscript
} from '../antigravity-transcript-import'
import { antigravityProfilesRoot, ensureAntigravityProfileDir } from './antigravity-profile-paths'
import { profileAccounts } from './antigravity-profile-accounts'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fs>()
  return { ...actual, lstat: vi.fn(actual.lstat) }
})
let dataDirectory: string
let userHome: string
const installation = (id: string) => `${id.repeat(8)}-1111-4111-8111-111111111111`
const mcp = 'mcp_oauth_tokens.json'
const token = 'antigravity-oauth-token'
const unified = `${token}-unified`
const marker = `${unified}-session`
const read = (folder: string, name: string) => fs.readFile(join(folder, name), 'utf8')
const store = (args: readonly string[]) => dirname(resolveAntigravityBrainDir({ args, env: {} }))
const launch = { fullAccess: false, pluginDirs: [] }
const chat = (
  sessionId: string,
  accountHome = { variable: 'GEMINI_HOME', path: join(userHome, '.gemini') }
) => agentSessionRecordFixture({ sessionId, provider: 'antigravity', accountHome })
const assertCurrent = () => undefined
beforeEach(async () => {
  dataDirectory = await fs.mkdtemp(join(tmpdir(), 'profile-chat-'))
  userHome = join(dataDirectory, 'user')
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dataDirectory)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fs.rm(dataDirectory, { recursive: true, force: true })
})

async function profile(id: string) {
  const dirs = await ensureAntigravityProfileDir(dataDirectory, id, { userHome })
  const { profileDir, appDataDir } = dirs
  await fs.writeFile(join(appDataDir, token), JSON.stringify({ access_token: id }))
  await fs.writeFile(join(appDataDir, 'installation_id'), installation(id))
  await profileAccounts(dataDirectory).edit((state) => ({
    accounts: [
      ...state.accounts.filter((a) => a.id !== id),
      {
        id,
        email: null,
        subject: id,
        authMethod: 'consumer',
        createdAt: 1,
        updatedAt: 1,
        needsReauth: false
      }
    ],
    selectedAccountId: state.selectedAccountId
  }))
  const accountHome = { variable: 'GEMINI_HOME', path: profileDir }
  const bound = acpLaunchSpecForAccount(spec, accountHome)
  const home = { HOME: userHome, USERPROFILE: userHome }
  const env = bound.account.environment(accountHome, { ...home, ...bound.env })
  await bound.account.prepare?.(env)
  const input = { dataDirectory, accountHome, env, assertCurrent }
  const start = async (sessionId: string, resumeNativeId?: string) => {
    const prepared = await bound.prepareSessionStore!({ ...input, sessionId, resumeNativeId })
    return store([...bound.args(launch), ...prepared!.args!])
  }
  const providerSessionId = 'old'
  const fork = (sourceSessionId: string, targetSessionId?: string) =>
    bound.prepareCopyStore!({ ...input, sourceSessionId, targetSessionId, providerSessionId })
  return { bound, profileDir, appDataDir, input, start, fork }
}

it('keeps concurrent chat and bot credentials private across account changes and refreshes', async () => {
  const [a, b] = await Promise.all([profile('A'), profile('B')])
  const [first, second, bot] = await Promise.all([a.start('chat'), b.start('chat'), a.start('bot')])
  expect(first).not.toBe(second)
  expect(() => a.bound.account.environment(b.input.accountHome, {})).toThrow('profile mismatch')
  await expect(a.start('bad', '../old')).rejects.toThrow('Invalid Antigravity conversation ID')
  expect(await read(first, token)).toBe('{"access_token":"A"}')
  expect(await read(second, token)).toBe('{"access_token":"B"}')
  expect(await read(bot, 'installation_id')).toBe(installation('A'))
  expect(await read(second, 'installation_id')).toBe(installation('B'))
  expect((await fs.lstat(join(first, token))).nlink).toBe(1)
  await fs.writeFile(join(first, token), 'slot refresh')
  expect(await read(a.appDataDir, token)).toBe('{"access_token":"A"}')
  const refresh = JSON.stringify({ unified: true, token: { access_token: 'new' } })
  await fs.writeFile(join(a.appDataDir, unified), refresh)
  await fs.writeFile(join(a.appDataDir, marker), '')
  await Promise.all([a.start('chat'), a.start('bot')])
  for (const dir of [first, bot]) {
    expect(await read(dir, unified)).toBe(refresh)
    expect(await read(dir, marker)).toBe('')
    expect(await fs.readdir(dir)).not.toContain(token)
  }
  expect(await read(second, token)).toBe('{"access_token":"B"}')
  await fs.rm(join(a.appDataDir, marker))
  await a.start('chat')
  expect((await fs.readdir(first)).filter((n) => n.startsWith(token))).toEqual([token])
  expect(await read(bot, unified)).toBe(refresh)
})

it('copies an old conversation for chat, fork and terminal without changing the original', async () => {
  const a = await profile('A')
  const { external, db, log, resume } = await history()
  const before = await fs.readdir(external, { recursive: true })
  const parent = await a.start('chat', 'old')
  expect(await read(parent, db)).toBe('external')
  await fs.writeFile(join(parent, db), 'parent')
  const input = { ...a.input, sessionId: 'chat', providerSessionId: 'old', launchEnv: a.input.env }
  expect(await findAntigravitySessionTranscript(input)).toBe(join(parent, log))
  const fork = await a.fork('chat', 'child')
  const child = store(fork.args)
  expect(await read(child, db)).toBe('parent')
  await fs.writeFile(join(child, 'conversations', 'new.db'), 'fork')
  await fork.finalize('new')
  await fork.cleanup()
  expect(await read(child, 'conversations/new.db')).toBe('fork')
  expect(await read(parent, db)).toBe('parent')
  expect(await resume(a.profileDir, 'different')).toBe(false)
  expect(await resume(a.profileDir, 'old')).toBe(true)
  expect(await read(a.appDataDir, db)).toBe('external')
  expect((await fs.readdir(external, { recursive: true })).sort()).toEqual(before.sort())
  expect(await read(external, db)).toBe('external')
  expect(await read(external, log)).toBe('original')
  expect(await fs.readdir(external)).not.toContain('installation_id')
})

it('uses the bound profile for tool configuration, discovery and disposable naming', async () => {
  const { bound, input, profileDir } = await profile('A')
  const bot = chat('bot', input.accountHome)
  expect(
    await acpChatHomeNow(spec, bot, { dataDirectory, resolveEnvironment: async () => input.env })
  ).toEqual(input.accountHome)
  expect(input.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
  expect(await bound.launchAccount?.atLaunch()).toBe('A')
  const argsAtHome = ['acp', '--gemini-dir', profileDir, '--app-data-dir', 'antigravity-cli']
  expect(bound.args(launch)).toEqual(argsAtHome)
  await fs.mkdir(join(profileDir, 'config'))
  const mcpServers = { private: { url: 'https://example.org/tools' } }
  await fs.writeFile(join(profileDir, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers }))
  const servers = await bound.ownMcpServers!({ cwd: dataDirectory, env: input.env, version: null })
  expect(servers.map((server) => server.name)).toEqual(['private'])
  const listing = bound.modelDiscovery
  if (listing?.kind !== 'session') {
    throw new Error('Expected session discovery')
  }
  const probe = await listing.createSessionFolder!(dataDirectory)
  const args = await listing.argsInSessionFolder!(probe.path, bound.args(launch), input.env)
  const probeAppData = join(probe.path, 'agy-home', 'antigravity-cli')
  expect(store(args)).toBe(probeAppData)
  const folder = await fs.mkdtemp(join(dataDirectory, 'naming-'))
  const task = spec.textTaskHome(input.accountHome, folder)!
  await task.spec.account.prepare?.(input.env)
  expect(store(task.spec.args(launch))).toBe(folder)
  for (const dir of [folder, probeAppData]) {
    expect(await read(dir, 'installation_id')).toBe(installation('A'))
    expect(await read(dir, token)).toBe('{"access_token":"A"}')
  }
  await probe.remove()
  const host = acpLaunchSpecForAccount(spec, chat('host').accountHome)
  expect(host.args(launch)).toEqual(['acp'])
  expect(host.env).not.toHaveProperty('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
})

async function history(external = join(userHome, '.gemini', 'antigravity-cli')) {
  const db = join('conversations', 'old.db')
  const log = join('brain', 'old', '.system_generated', 'logs', 'transcript_full.jsonl')
  await fs.mkdir(join(external, 'conversations'), { recursive: true })
  await fs.mkdir(dirname(join(external, log)), { recursive: true })
  await fs.writeFile(join(external, db), 'external')
  await fs.writeFile(join(external, log), 'original')
  const resume = (profileDir: string, sessionId?: string) =>
    prepareAntigravitySlotResumeForTerminal({
      dataDirectory,
      userHome,
      profileDir,
      sessionId,
      filePath: join(external, log),
      isConversationOwned: () => false
    })
  return { external, db, log, resume }
}

it.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false]
])(
  'adopts external history with selected private launch (explicit %s, host key %s)',
  async (explicit, key) => {
    const a = await profile('A')
    const { external, db, log } = await history()
    await history(a.appDataDir)
    await fs.writeFile(join(a.appDataDir, db), 'stale')
    const privateLog = join(a.appDataDir, log)
    await (explicit ? fs.writeFile(privateLog, 'stale') : fs.rm(privateLog))
    const settings = key ? { modelProvider: 'key' } : {}
    await fs.writeFile(join(external, 'settings.json'), JSON.stringify(settings))
    const agent = 'antigravity'
    const sessionId = 'adopted'
    const providerSessionId = 'old'
    const adoption = await resolveStructuredAgentSessionAdoptionForCreate({
      agent,
      settings: {},
      providerSessionId,
      transcriptImport: ANTIGRAVITY_TRANSCRIPT_IMPORT,
      launchEnv: a.input.env,
      workspaceCwd: dataDirectory,
      selectedAccountHome: a.input.accountHome,
      conversationName: 'History',
      resolveTranscriptSource: () =>
        explicit ? { kind: 'matched', transcriptPath: join(external, log) } : { kind: 'none' }
    })
    expect(adoption.transcriptPath).toBe(join(external, log))
    const request = reserveRequestFor({
      sessionId,
      callerKey: 'caller',
      fingerprint: 'fp',
      now: 1,
      authority: {
        spawnToken: 'spawn',
        claimKeyId: 'key',
        handoffOperationId: null,
        probe: { outcome: 'indeterminate', reason: 'new' }
      },
      params: {
        agent,
        provider: agent,
        runtimeKind: 'native',
        accountHome: adoption.accountHome,
        location: agentSessionRecordFixture({ sessionId }).location,
        envelope: {
          sessionId,
          clientOperationId: 'create',
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        adopt: structuredAgentSessionAdoptAttach({
          ...adoption,
          definition: { agent, handleTransport: 'acp' },
          handleNamesTranscript: undefined,
          providerSessionId,
          workspaceCwd: dataDirectory
        })
      }
    })
    const { record } = applyAgentSessionReservation(
      {
        records: new Map(),
        operations: new Map(),
        unreadableRecords: new Map(),
        retiredClaimKeys: [],
        sessionTabs: null
      },
      request,
      1000
    )
    expect(record.accountHome).toEqual(a.input.accountHome)
    const bound = acpLaunchSpecForAccount(spec, record.accountHome)
    const link = record.providerHandleChain[0]
    const resume = { sessionId: link.handle.nativeId, adopted: true as const }
    const prepared = await prepareAcpLaunch(
      async () => ({
        command: '/fixture/agy',
        commitSessionMigration: undefined,
        spec: bound,
        args: bound.args(launch),
        env: a.input.env,
        sessionId: record.sessionId,
        dataDirectory,
        accountHome: record.accountHome,
        adoptedTranscript: link.antigravityTranscript,
        resume
      }),
      assertCurrent
    )
    const action = { kind: 'resume' as const, sessionId: providerSessionId }
    await settleAcpSessionMigration(prepared, null, action, resume, assertCurrent)
    const slot = store(prepared.args)
    expect(await read(slot, token)).toBe('{"access_token":"A"}')
    expect(await read(slot, db)).toBe('external')
    expect(await read(slot, log)).toBe('original')
    expect(await read(external, db)).toBe('external')
    expect(await read(external, log)).toBe('original')
    expect(await fs.readdir(external)).not.toContain('installation_id')
  }
)

it('refuses linked destinations without touching external history', async () => {
  const a = await profile('A')
  const { external, db, log, resume } = await history()
  const empty = await fs.mkdtemp(join(dataDirectory, 'empty-'))
  for (const name of ['conversations', 'brain']) {
    const target = join(a.appDataDir, name)
    await fs.symlink(name === 'brain' ? join(external, name) : empty, target, 'junction')
    const before = await fs.readdir(a.appDataDir)
    await expect(resume(a.profileDir)).rejects.toThrow()
    expect(await fs.readdir(a.appDataDir)).toEqual(before)
    await fs.rm(target)
  }
  const slot = await a.start('chat')
  for (const alias of process.platform === 'win32' ? [fs.link] : [fs.link, fs.symlink]) {
    const leaf = join(slot, 'conversations', 'old.DB')
    await alias(join(external, db), leaf)
    await expect(a.start('chat')).rejects.toThrow('Unsafe')
    await fs.rm(leaf)
  }
  expect(await read(external, db)).toBe('external')
  expect(await read(external, log)).toBe('original')
})

it.each([true, false])('isolates writable MCP credentials (seeded %s)', async (seeded) => {
  const a = await profile('A')
  if (seeded) {
    await fs.writeFile(join(a.appDataDir, mcp), 'canonical')
  }
  const first = await a.start('first')
  const second = await a.start('second')
  await fs.writeFile(join(first, mcp), 'changed')
  await fs.writeFile(join(first, 'installation_id'), 'changed')
  expect(await read(a.appDataDir, 'installation_id')).toBe(installation('A'))
  for (const dir of [a.appDataDir, second]) {
    if (seeded) {
      expect(await read(dir, mcp)).toBe('canonical')
    } else {
      expect(await fs.readdir(dir)).not.toContain(mcp)
    }
  }
})
function cleanupFor(records: ReturnType<typeof chat>[], hasLiveChild = () => false) {
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  return createChatFileCleanup({
    stateDirectory: dataDirectory,
    listHeldSessionIds: () => [...byId.keys(), 'unrelated'],
    listRecords: () => records,
    getRecord: (id) => byId.get(id),
    hasLiveChild,
    serialize: (_, run) => run(),
    deleteSessionCheckpoints: async () => {},
    logger: { warn: vi.fn(), error: vi.fn() }
  })
}
it.each([100, 1000])('only probes inventoried profile slots for %i chats', async (length) => {
  const records = Array.from({ length }, (_, i) => chat(String(i)))
  const cleanup = cleanupFor(records)
  const root = antigravityProfilesRoot(dataDirectory)
  const stat = vi.mocked(fs.lstat)
  const inSlots = (p: string) => dirname(p).endsWith(`${sep}agy-sessions`)
  const sweep = async (...matches: string[]) => {
    stat.mockClear()
    expect((await cleanup.sweep()).failed).toBe(0)
    const probes = stat.mock.calls.filter(([, opts]) => !opts).map(([path]) => String(path))
    expect(probes.filter((p) => p === root)).toHaveLength(1)
    expect(probes.filter((p) => p.startsWith(`${root}${sep}`) && inSlots(p))).toEqual(matches)
  }
  await sweep()
  await fs.mkdir(root, { mode: 0o700 })
  await sweep()
  const a = await profile('A')
  await (await profile('B')).start('unrelated')
  await sweep()
  const retired = await a.start('0')
  await sweep(retired)
  expect(await fs.readdir(retired)).not.toContain(token)
})
function afterWrite(run: (path: string) => Promise<void>) {
  const write = credentials.writeCredentialFileAtomic
  return vi.spyOn(credentials, 'writeCredentialFileAtomic').mockImplementation(async (...args) => {
    const result = await write(...args)
    await run(args[0])
    return result
  })
}

it('restores the selected unified login on a mid-refresh change and strips retired slots after exit', async () => {
  const a = await profile('A')
  const saved = JSON.stringify({ unified: true, token: { access_token: 'one' } })
  await fs.writeFile(join(a.appDataDir, unified), saved)
  await fs.writeFile(join(a.appDataDir, marker), '')
  const slot = await a.start('chat')
  await fs.writeFile(join(slot, 'conversations', 'old.db'), 'history')
  await fs.writeFile(join(a.appDataDir, unified), saved.replace('one', 'two'))
  const changing = afterWrite(async (path) => {
    if (path === join(slot, unified)) {
      await fs.writeFile(join(a.appDataDir, unified), saved)
    }
  })
  await expect(a.start('chat')).rejects.toThrow('login changed')
  expect(await read(slot, unified)).toBe(saved)
  expect(await read(slot, marker)).toBe('')
  const cache = join(slot, 'cache', 'acp-auth-state.json')
  const sentinel = join(dataDirectory, 'sentinel')
  await fs.writeFile(sentinel, 'original')
  await (process.platform === 'win32' ? fs.link : fs.symlink)(sentinel, cache)
  changing.mockRestore()
  await a.start('chat')
  await expect(fs.lstat(cache)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(sentinel, 'utf8')).toBe('original')
  const b = await profile('B')
  const other = await b.start('chat')
  const open = dirs.openDirectory
  vi.spyOn(dirs, 'openDirectory').mockImplementation((path) =>
    path === dirname(slot) ? Promise.reject(new Error('listing failed')) : open(path)
  )
  await cleanupFor([chat('chat')]).sweep()
  expect(await fs.readdir(slot)).not.toContain(unified)
  expect(await fs.readdir(other)).not.toContain(token)
  await Promise.all([a.start('chat'), b.start('chat')])
  await fs.mkdir(join(slot, mcp))
  const publish = vi.spyOn(stranded, 'publishStrandedAgyLogin')
  const record = chat('chat', b.input.accountHome)
  let live = true
  const cleanup = cleanupFor([record], () => live)
  await cleanup.chatAgentEnded(record)
  expect(await read(slot, unified)).toBe(saved)
  live = false
  await cleanup.chatAgentEnded(record)
  expect((await fs.readdir(slot)).filter((name) => name.startsWith(token))).toEqual([])
  expect(await read(slot, 'conversations/old.db')).toBe('history')
  expect(await fs.readdir(other)).not.toContain(token)
  await cleanup.chatForgotten(record)
  await expect(fs.lstat(other)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.lstat(slot)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(publish).not.toHaveBeenCalled()
})

it('reserves a fork until cleanup and never deletes an occupied target', async () => {
  const a = await profile('A')
  const { db, log } = await history()
  await a.start('parent', 'old')
  const fork = (target?: string) => a.fork('parent', target)
  const first = await fork('child')
  const next = fork('child')
  await first.cleanup()
  const second = await next
  await first.cleanup()
  expect(await read(store(second.args), db)).toBe('external')
  await second.cleanup()
  const occupied = await a.start('child', 'old')
  await expect(fork('child')).rejects.toThrow()
  expect(await read(occupied, db)).toBe('external')
  expect(await read(occupied, log)).toBe('original')
  const temp = await fork()
  await expect(temp.finalize('missing')).rejects.toThrow('Missing')
  const dir = store(temp.args)
  const subs = join(dir, 'brain/new/.system_generated/subagents')
  await fs.mkdir(subs, { recursive: true })
  await fs.writeFile(join(subs, 'C.json'), '{}')
  await fs.writeFile(join(dir, 'conversations/new.db'), 'new')
  const canonical = join(a.appDataDir, 'brain/C')
  await fs.mkdir(canonical, { recursive: true })
  await expect(temp.finalize('new')).rejects.toThrow()
  await fs.mkdir(join(dir, 'brain/C'))
  await expect(temp.finalize('new')).rejects.toThrow()
  expect(await fs.readdir(dirname(canonical))).toEqual(['C'])
  await fs.rmdir(canonical)
  await temp.finalize('new')
  expect(await read(a.appDataDir, 'conversations/new.db')).toBe('new')
  await temp.cleanup()
})

it('removes newly copied login files when initial preparation fails verification', async () => {
  const a = await profile('A')
  await fs.writeFile(join(a.appDataDir, mcp), 'private')
  let slot = ''
  afterWrite(async (path) => {
    if (path.endsWith(token)) {
      slot = dirname(path)
      await fs.writeFile(join(a.appDataDir, token), 'changed')
    }
  })
  await expect(a.start('failed')).rejects.toThrow('login changed')
  const files = await fs.readdir(slot)
  expect(files.filter((name) => name.startsWith(token) || name === mcp)).toEqual([])
})
