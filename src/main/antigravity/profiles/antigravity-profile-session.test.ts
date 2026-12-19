import {
  resolveStructuredAgentSessionAdoptionForCreate,
  structuredAgentSessionAdoptAttach
} from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { reserveRequestFor } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { applyAgentSessionReservation } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import { prepareAcpLaunch } from '../../acp/launch/acp-structured-launch-preparation'
import { settleAcpSessionMigration } from '../../acp/launch/acp-session-store-migration'
import { createChatFileCleanup } from '../../native-chat/chat-files/chat-file-cleanup'
import * as stranded from '../agy-stranded-login'
import * as credentials from '../../credentials/integration-credential-file'
import {
  symlink,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'

let dataDirectory: string
let userHome: string
const installation = (id: string) => `${id.repeat(8)}-1111-4111-8111-111111111111`
const token = 'antigravity-oauth-token'
const unified = `${token}-unified`
const marker = `${unified}-session`
const read = (folder: string, name: string) => readFile(join(folder, name), 'utf8')
const store = (args: readonly string[]) => dirname(resolveAntigravityBrainDir({ args, env: {} }))
const launch = { fullAccess: false, pluginDirs: [] }
const assertCurrent = () => undefined
beforeEach(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'profile-chat-'))
  userHome = join(dataDirectory, 'user')
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dataDirectory)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(dataDirectory, { recursive: true, force: true })
})

async function profile(id: string) {
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(dataDirectory, id, {
    userHome
  })
  await writeFile(join(appDataDir, token), JSON.stringify({ access_token: id }))
  await writeFile(join(appDataDir, 'installation_id'), installation(id))
  const accountHome = { variable: 'GEMINI_HOME', path: profileDir }
  const bound = acpLaunchSpecForAccount(spec, accountHome)
  const env = bound.account.environment(accountHome, {
    HOME: userHome,
    USERPROFILE: userHome,
    ...bound.env
  })
  await bound.account.prepare?.(env)
  const input = { dataDirectory, accountHome, env, assertCurrent }
  const start = async (sessionId: string, resumeNativeId?: string) => {
    const prepared = await bound.prepareSessionStore!({ ...input, sessionId, resumeNativeId })
    return store([...bound.args(launch), ...prepared!.args!])
  }
  return { bound, profileDir, appDataDir, input, start }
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
  expect((await lstat(join(first, token))).nlink).toBe(1)
  await writeFile(join(first, token), 'slot refresh')
  expect(await read(a.appDataDir, token)).toBe('{"access_token":"A"}')
  const refresh = JSON.stringify({ unified: true, token: { access_token: 'new' } })
  await writeFile(join(a.appDataDir, unified), refresh)
  await writeFile(join(a.appDataDir, marker), '')
  await Promise.all([a.start('chat'), a.start('bot')])
  for (const dir of [first, bot]) {
    expect(await read(dir, unified)).toBe(refresh)
    expect(await read(dir, marker)).toBe('')
    expect(await readdir(dir)).not.toContain(token)
  }
  expect(await read(second, token)).toBe('{"access_token":"B"}')
  await rm(join(a.appDataDir, marker))
  await a.start('chat')
  expect((await readdir(first)).filter((n) => n.startsWith(token))).toEqual([token])
  expect(await read(bot, unified)).toBe(refresh)
})

it('copies an old conversation for chat, fork and terminal without changing the original', async () => {
  const a = await profile('A')
  const { external, db, log } = await history()
  const before = await readdir(external, { recursive: true })
  const parent = await a.start('chat', 'old')
  expect(await read(parent, db)).toBe('external')
  await writeFile(join(parent, db), 'parent')
  expect(
    await findAntigravitySessionTranscript({
      ...a.input,
      sessionId: 'chat',
      providerSessionId: 'old',
      launchEnv: a.input.env
    })
  ).toBe(join(parent, log))
  const fork = await a.bound.prepareCopyStore!({
    ...a.input,
    sourceSessionId: 'chat',
    targetSessionId: 'child',
    providerSessionId: 'old'
  })
  const child = store(fork.args)
  expect(await read(child, db)).toBe('parent')
  await writeFile(join(child, 'conversations', 'new.db'), 'fork')
  await fork.finalize('new')
  await fork.cleanup()
  expect(await read(child, 'conversations/new.db')).toBe('fork')
  expect(await read(parent, db)).toBe('parent')
  const resume = (sessionId: string) =>
    prepareAntigravitySlotResumeForTerminal({
      sessionId,
      userHome,
      dataDirectory,
      profileDir: a.profileDir,
      filePath: join(external, log),
      isConversationOwned: () => false
    })
  expect(await resume('different')).toBe(false)
  expect(await resume('old')).toBe(true)
  expect(await read(a.appDataDir, db)).toBe('external')
  expect(await readdir(external, { recursive: true })).toEqual(before)
  expect(await read(external, db)).toBe('external')
  expect(await read(external, log)).toBe('original')
  await expect(lstat(join(external, 'installation_id'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('uses the bound profile for tool configuration, discovery and disposable naming', async () => {
  const { bound, input, profileDir } = await profile('A')
  const bot = agentSessionRecordFixture({
    sessionId: 'bot',
    provider: 'antigravity',
    accountHome: input.accountHome
  })
  expect(
    await acpChatHomeNow(spec, bot, { dataDirectory, resolveEnvironment: async () => input.env })
  ).toEqual(input.accountHome)
  expect(input.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
  expect(await bound.launchAccount?.atLaunch()).toBe('A')
  expect(bound.args(launch)).toEqual([
    'acp',
    '--gemini-dir',
    profileDir,
    '--app-data-dir',
    'antigravity-cli'
  ])
  await mkdir(join(profileDir, 'config'))
  await writeFile(
    join(profileDir, 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { private: { url: 'https://example.org/tools' } } })
  )
  const servers = await bound.ownMcpServers!({ cwd: dataDirectory, env: input.env, version: null })
  expect(servers.map((server) => server.name)).toEqual(['private'])
  const listing = bound.modelDiscovery
  if (listing?.kind !== 'session') {
    throw new Error('Expected session discovery')
  }
  const probe = await listing.createSessionFolder!(dataDirectory)
  const args = await listing.argsInSessionFolder!(probe.path, bound.args(launch), input.env)
  expect(store(args)).toBe(probe.path)
  const folder = await mkdtemp(join(dataDirectory, 'naming-'))
  const task = spec.textTaskHome(input.accountHome, folder)!
  await task.spec.account.prepare?.(input.env)
  expect(store(task.spec.args(launch))).toBe(folder)
  for (const dir of [folder, probe.path]) {
    expect(await read(dir, 'installation_id')).toBe(installation('A'))
    expect(await read(dir, token)).toBe('{"access_token":"A"}')
  }
  await probe.remove()
  const host = acpLaunchSpecForAccount(spec, {
    variable: 'GEMINI_HOME',
    path: join(userHome, '.gemini')
  })
  expect(host.args(launch)).toEqual(['acp'])
  expect(host.env).not.toHaveProperty('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
})

async function history() {
  const external = join(userHome, '.gemini', 'antigravity-cli')
  const db = join('conversations', 'old.db')
  const log = join('brain', 'old', '.system_generated', 'logs', 'transcript_full.jsonl')
  await mkdir(join(external, 'conversations'), { recursive: true })
  await mkdir(dirname(join(external, log)), { recursive: true })
  await writeFile(join(external, db), 'external')
  await writeFile(join(external, log), 'original')
  return { external, db, log }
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
    await writeFile(
      join(external, 'settings.json'),
      JSON.stringify(key ? { modelProvider: 'key' } : {})
    )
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
    const resume = {
      sessionId: record.providerHandleChain[0].handle.nativeId,
      adopted: true as const
    }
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
        resume
      }),
      assertCurrent
    )
    await settleAcpSessionMigration(
      prepared,
      null,
      { kind: 'resume', sessionId: providerSessionId },
      resume,
      assertCurrent
    )
    const slot = store(prepared.args)
    expect(await read(slot, token)).toBe('{"access_token":"A"}')
    expect(await read(slot, db)).toBe('external')
    expect(await read(slot, log)).toBe('original')
    expect(await read(external, db)).toBe('external')
    expect(await read(external, log)).toBe('original')
    expect(await readdir(external)).not.toContain('installation_id')
  }
)

it('refuses linked destinations without touching external history', async () => {
  const a = await profile('A')
  const { external, db, log } = await history()
  await symlink(join(external, 'brain'), join(a.appDataDir, 'brain'), 'junction')
  await expect(
    prepareAntigravitySlotResumeForTerminal({
      dataDirectory,
      userHome,
      profileDir: a.profileDir,
      filePath: join(external, log),
      isConversationOwned: () => false
    })
  ).rejects.toThrow()
  const slot = await a.start('chat')
  for (const alias of process.platform === 'win32' ? [link] : [link, symlink]) {
    await alias(join(external, db), join(slot, db))
    await expect(a.start('chat', 'old')).rejects.toThrow('Unsafe')
    await rm(join(slot, db))
  }
  expect(await read(external, db)).toBe('external')
  expect(await read(external, log)).toBe('original')
})

it.each([true, false])('isolates writable MCP credentials (seeded %s)', async (seeded) => {
  const a = await profile('A')
  const mcp = 'mcp_oauth_tokens.json'
  if (seeded) {
    await writeFile(join(a.appDataDir, mcp), 'canonical')
  }
  const first = await a.start('first')
  const second = await a.start('second')
  await writeFile(join(first, mcp), 'changed')
  await writeFile(join(first, 'installation_id'), 'changed')
  expect(await read(a.appDataDir, 'installation_id')).toBe(installation('A'))
  for (const dir of [a.appDataDir, second]) {
    if (seeded) {
      expect(await read(dir, mcp)).toBe('canonical')
    } else {
      expect(await readdir(dir)).not.toContain(mcp)
    }
  }
})

it('restores the selected unified login on a mid-refresh change and strips retired slots after exit', async () => {
  const a = await profile('A')
  const saved = JSON.stringify({ unified: true, token: { access_token: 'one' } })
  await writeFile(join(a.appDataDir, unified), saved)
  await writeFile(join(a.appDataDir, marker), '')
  const slot = await a.start('chat')
  await writeFile(join(slot, 'conversations', 'old.db'), 'history')
  await writeFile(join(a.appDataDir, unified), saved.replace('one', 'two'))
  const write = credentials.writeCredentialFileAtomic
  const changing = vi
    .spyOn(credentials, 'writeCredentialFileAtomic')
    .mockImplementation(async (...args) => {
      const result = await write(...args)
      if (args[0] === join(slot, unified)) {
        await writeFile(join(a.appDataDir, unified), saved)
      }
      return result
    })
  await expect(a.start('chat')).rejects.toThrow('login changed')
  expect(await read(slot, unified)).toBe(saved)
  expect(await read(slot, marker)).toBe('')
  const cache = join(slot, 'cache', 'acp-auth-state.json')
  const sentinel = join(dataDirectory, 'sentinel')
  await writeFile(sentinel, 'original')
  await (process.platform === 'win32' ? link : symlink)(sentinel, cache)
  changing.mockRestore()
  await a.start('chat')
  await expect(lstat(cache)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(sentinel, 'utf8')).toBe('original')
  const publish = vi.spyOn(stranded, 'publishStrandedAgyLogin')
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    provider: 'antigravity',
    accountHome: (await profile('B')).input.accountHome
  })
  let live = true
  const cleanup = createChatFileCleanup({
    stateDirectory: dataDirectory,
    listHeldSessionIds: () => ['chat'],
    listRecords: () => [record],
    getRecord: () => record,
    hasLiveChild: () => live,
    serialize: (_, run) => run(),
    deleteSessionCheckpoints: async () => {},
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  await cleanup.chatAgentEnded(record)
  expect(await read(slot, unified)).toBe(saved)
  live = false
  await cleanup.chatAgentEnded(record)
  expect((await readdir(slot)).filter((name) => name.startsWith(token))).toEqual([])
  expect(await read(slot, 'conversations/old.db')).toBe('history')
  await cleanup.chatForgotten(record)
  await expect(lstat(slot)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(publish).not.toHaveBeenCalled()
})

it('reserves a fork until cleanup and never deletes an occupied target', async () => {
  const a = await profile('A')
  await history()
  await a.start('parent', 'old')
  const fork = (targetSessionId?: string) =>
    a.bound.prepareCopyStore!({
      ...a.input,
      sourceSessionId: 'parent',
      targetSessionId,
      providerSessionId: 'old'
    })
  const first = await fork('child')
  const next = fork('child')
  await first.cleanup()
  const second = await next
  await first.cleanup()
  expect(await read(store(second.args), 'conversations/old.db')).toBe('external')
  await second.cleanup()
  const occupied = await a.start('child', 'old')
  await expect(fork('child')).rejects.toThrow()
  expect(await read(occupied, 'conversations/old.db')).toBe('external')
  expect(await read(occupied, 'brain/old/.system_generated/logs/transcript_full.jsonl')).toBe(
    'original'
  )
  const temp = await fork()
  await expect(temp.finalize('missing')).rejects.toThrow('Missing')
  await temp.cleanup()
})

it('removes newly copied login files when initial preparation fails verification', async () => {
  const a = await profile('A')
  const mcp = 'mcp_oauth_tokens.json'
  await writeFile(join(a.appDataDir, mcp), 'private')
  const write = credentials.writeCredentialFileAtomic
  let slot = ''
  vi.spyOn(credentials, 'writeCredentialFileAtomic').mockImplementation(async (...args) => {
    const result = await write(...args)
    if (args[0].endsWith(token)) {
      slot = dirname(args[0])
      await writeFile(join(a.appDataDir, token), 'changed')
    }
    return result
  })
  await expect(a.start('failed')).rejects.toThrow('login changed')
  expect((await readdir(slot)).filter((name) => name.startsWith(token) || name === mcp)).toEqual([])
})
