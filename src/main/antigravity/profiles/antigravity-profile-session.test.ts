import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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
import { findAntigravitySessionTranscript } from '../antigravity-transcript-import'
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'

let dataDirectory: string
let userHome: string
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
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dataDirectory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dataDirectory, { recursive: true, force: true })
})

async function profile(id: string) {
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(dataDirectory, id, {
    userHome
  })
  await writeFile(join(appDataDir, token), JSON.stringify({ access_token: id }))
  await writeFile(join(appDataDir, 'installation_id'), id)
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
  expect(await read(bot, 'installation_id')).toBe('A')
  expect(await read(second, 'installation_id')).toBe('B')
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
  const external = join(userHome, '.gemini', 'antigravity-cli')
  const db = join('conversations', 'old.db')
  const log = join('brain', 'old', '.system_generated', 'logs', 'transcript_full.jsonl')
  await mkdir(join(external, 'conversations'), { recursive: true })
  await mkdir(dirname(join(external, log)), { recursive: true })
  await writeFile(join(external, db), 'external')
  await writeFile(join(external, log), 'original')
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
    expect(await read(dir, 'installation_id')).toBe('A')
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
