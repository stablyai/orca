import * as capabilities from './agy-isolation-capability'
import { resolveAgyProfileLaunch } from './agy-profile-launch'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as hooks } from '../antigravity-session-store-hooks'
import { credential } from '../native-account-test-fixtures'
import * as adoptionApi from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { reserveRequestFor } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { applyAgentSessionReservation } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import { prepareAcpLaunch } from '../../acp/launch/acp-structured-launch-preparation'
import { settleAcpSessionMigration } from '../../acp/launch/acp-session-store-migration'
import { createChatFileCleanup } from '../../native-chat/chat-files/chat-file-cleanup'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as copyMod from '../../../shared/copy-path'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as app from '../../../shared/app-lifecycle/app-environment'
import * as credentials from '../../credentials/integration-credential-file'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acpChatHomeNow } from '../../acp/launch/acp-launch-home-before-first-turn'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import * as paths from '../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { resolveAntigravityBrainDir } from '../antigravity-brain-paths'
import { stageAntigravitySessionMigration } from '../antigravity-session-migration'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import * as imports from '../antigravity-transcript-import'
import { profileAccounts } from './antigravity-profile-accounts'
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'

vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof fs>()
  return { ...m, lstat: vi.fn(m.lstat), copyFile: vi.fn(m.copyFile) }
})
let [dataDirectory, userHome] = ['', '']
const install = (id: string) => `${id.repeat(8)}-1111-4111-8111-111111111111`
const [mcp, token] = ['mcp_oauth_tokens.json', 'antigravity-oauth-token']
const [unified, marker] = [`${token}-unified`, `${token}-unified-session`]
const tok = (id: string) => JSON.stringify({ access_token: id })
const read = (d: string, n: string) => fs.readFile(join(d, n), 'utf8')
const readAll = (d: string, ...ns: string[]) => Promise.all(ns.map((n) => read(d, n)))
const w = (d: string, n: string, s: string) => fs.writeFile(join(d, n), s)
const mk = (p: string) => fs.mkdir(p, { recursive: true })
const put = (p: string, s: string) => mk(dirname(p)).then(() => fs.writeFile(p, s))
const putAll = (d: string, m: Record<string, string>) =>
  Promise.all(Object.entries(m).map(([k, v]) => put(join(d, k), v)))
const missing = (p: string) => expect(fs.lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const linkFile = process.platform === 'win32' ? fs.link : fs.symlink
const store = (args: readonly string[]) => dirname(resolveAntigravityBrainDir({ args, env: {} }))
const launch = { fullAccess: false, pluginDirs: [] }
const chat = (id: string, home = { variable: 'GEMINI_HOME', path: join(userHome, '.gemini') }) =>
  agentSessionRecordFixture({ sessionId: id, provider: 'antigravity', accountHome: home })
const assertCurrent = () => undefined
beforeEach(async () => {
  dataDirectory = await fs.mkdtemp(join(tmpdir(), 'profile-chat-'))
  userHome = join(dataDirectory, 'user')
  await mk(userHome)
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
  const opt = { userHome }
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(dataDirectory, id, opt)
  await putAll(appDataDir, { [token]: tok(id), installation_id: install(id) })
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
  const baseEnv = { HOME: userHome, USERPROFILE: userHome, ...bound.env }
  const env = bound.account.environment(accountHome, baseEnv)
  await bound.account.prepare?.(env)
  const input = { dataDirectory, accountHome, env, assertCurrent }
  const start = async (sessionId: string, resumeNativeId?: string) => {
    const p = await bound.prepareSessionStore!({ ...input, sessionId, resumeNativeId })
    return store([...bound.args(launch), ...p!.args!])
  }
  const copyBase = { ...input, providerSessionId: 'old' }
  const fork = (sourceSessionId: string, targetSessionId?: string) =>
    bound.prepareCopyStore!({ ...copyBase, sourceSessionId, targetSessionId })
  return { bound, profileDir, appDataDir, input, start, fork }
}
it('keeps concurrent chat and bot credentials private across account changes and refreshes', async () => {
  const [a, b] = await Promise.all([profile('A'), profile('B')])
  const [first, second, bot] = await Promise.all([
    a.start('chat'),
    b.start('second'),
    a.start('bot')
  ])
  expect(first).not.toBe(second)
  await expect(a.start('bad', '../old')).rejects.toThrow('Invalid Antigravity conversation ID')
  expect(await read(first, token)).toBe(tok('A'))
  expect(await readAll(second, token, 'installation_id')).toEqual([tok('B'), install('B')])
  expect(await read(bot, 'installation_id')).toBe(install('A'))
  expect((await fs.lstat(join(first, token))).nlink).toBe(1)
  await w(first, token, 'slot refresh')
  expect(await read(a.appDataDir, token)).toBe(tok('A'))
  const refresh = JSON.stringify({ unified: true, token: { access_token: 'new' } })
  await putAll(a.appDataDir, { [unified]: refresh, [marker]: '' })
  await Promise.all([a.start('chat'), a.start('bot')])
  for (const dir of [first, bot]) {
    expect(await readAll(dir, unified, marker)).toEqual([refresh, ''])
    expect(await fs.readdir(dir)).not.toContain(token)
  }
  expect(await read(second, token)).toBe('{"access_token":"B"}')
  await fs.rm(join(a.appDataDir, marker))
  await a.start('chat')
  expect((await fs.readdir(first)).filter((n) => n.startsWith(token))).toEqual([token])
  expect(await read(bot, unified)).toBe(refresh)
})
it('copies an old conversation for chat and fork without changing the original', async () => {
  const a = await profile('A')
  const { external, db, log } = await history()
  await w(external, mcp, '{}')
  const before = await fs.readdir(external, { recursive: true })
  const parent = await a.start('chat', 'old')
  expect(await read(parent, db)).toBe('external')
  await w(parent, db, 'parent')
  const q = { ...a.input, sessionId: 'chat', providerSessionId: 'old', launchEnv: a.input.env }
  expect(await imports.findAntigravitySessionTranscript(q)).toBe(join(parent, log))
  const fork = await a.fork('chat', 'child')
  const child = store(fork.args)
  expect(await read(child, db)).toBe('parent')
  await w(child, 'conversations/new.db', 'fork')
  await fork.finalize('new')
  await fork.cleanup()
  expect(await read(child, 'conversations/new.db')).toBe('fork')
  expect(await read(parent, db)).toBe('parent')
  expect((await fs.readdir(external, { recursive: true })).sort()).toEqual(before.sort())
  expect(await readAll(external, db, log)).toEqual(['external', 'original'])
  expect(await fs.readdir(external)).not.toContain('installation_id')
})
it('uses the bound profile for tool configuration, discovery and disposable naming', async () => {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const { bound, input, profileDir } = await profile('A')
  const opts = { dataDirectory, resolveEnvironment: async () => input.env }
  await profileAccounts(dataDirectory).edit(() => ({ selectedAccountId: 'A' }))
  const bot = chat('bot')
  expect(await acpChatHomeNow(spec, bot, opts)).toEqual(input.accountHome)
  expect(input.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
  expect(await bound.launchAccount?.atLaunch()).toBe('A')
  const homeArgs = ['acp', '--gemini-dir', profileDir, '--app-data-dir', 'antigravity-cli']
  expect(bound.args(launch)).toEqual(homeArgs)
  const cfg = JSON.stringify({ mcpServers: { private: { url: 'https://example.org/tools' } } })
  await put(join(profileDir, 'config/mcp_config.json'), cfg)
  const servers = await bound.ownMcpServers!({ cwd: dataDirectory, env: input.env, version: null })
  expect(servers.map((s) => s.name)).toEqual(['private'])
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
    expect(await readAll(dir, 'installation_id', token)).toEqual([install('A'), tok('A')])
  }
  await probe.remove()
  const host = acpLaunchSpecForAccount(spec, chat('host').accountHome)
  expect(host.args(launch)).toEqual(['acp'])
  expect(host.env).not.toHaveProperty('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
})
async function history(external = join(userHome, '.gemini', 'antigravity-cli'), id = 'old') {
  const db = join('conversations', `${id}.db`)
  const log = join('brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
  await putAll(external, { [db]: 'external', [log]: 'original' })
  return { external, db, log }
}
type Profile = Awaited<ReturnType<typeof profile>>
async function adoptInto(a: Profile, sessionId: string, tp?: string, providerSessionId = 'old') {
  const base = { agent: 'antigravity' as const, providerSessionId, workspaceCwd: dataDirectory }
  const src = () =>
    tp ? ({ kind: 'matched', transcriptPath: tp } as const) : ({ kind: 'none' } as const)
  const a0 = { ...base, settings: {}, transcriptImport: imports.ANTIGRAVITY_TRANSCRIPT_IMPORT }
  const a1 = { ...a0, launchEnv: a.input.env, selectedAccountHome: a.input.accountHome }
  const a2 = { ...a1, conversationName: 'History', resolveTranscriptSource: src }
  const adoption = await adoptionApi.resolveStructuredAgentSessionAdoptionForCreate(a2)
  const probe = { outcome: 'indeterminate' as const, reason: 'new' }
  const authority = { spawnToken: 's', claimKeyId: 'k', handoffOperationId: null, probe }
  const e0 = { sessionId, clientOperationId: 'c', expectedRuntimeFence: null }
  const envelope = { ...e0, payloadFingerprint: '' }
  const definition = { agent: base.agent, handleTransport: 'acp' as const }
  const a3 = { ...adoption, ...base, definition, handleNamesTranscript: undefined }
  const adopt = adoptionApi.structuredAgentSessionAdoptAttach(a3)
  const { location } = agentSessionRecordFixture({ sessionId })
  const p0 = { ...base, provider: base.agent, runtimeKind: 'native' as const }
  const params = { ...p0, accountHome: adoption.accountHome, location, envelope, adopt }
  const r0 = { sessionId, callerKey: 'c', fingerprint: 'f', now: 1 }
  const req = reserveRequestFor({ ...r0, authority, params })
  const m = () => new Map()
  const maps = { records: m(), operations: m(), unreadableRecords: m() }
  const st = { ...maps, retiredClaimKeys: [], sessionTabs: null }
  const { record } = applyAgentSessionReservation(st, req, 1000)
  const bound = acpLaunchSpecForAccount(spec, record.accountHome)
  const link = record.providerHandleChain[0]
  const resume = { sessionId: link.handle.nativeId, adopted: true as const }
  const c0 = { ...a.input, command: '/fixture/agy', commitSessionMigration: undefined, spec: bound }
  const c1 = { ...c0, args: bound.args(launch), sessionId: record.sessionId }
  const ctx = { ...c1, adoptedTranscript: link.antigravityTranscript, resume }
  const prepared = await prepareAcpLaunch(async () => ctx, assertCurrent)
  const act = { kind: 'resume' as const, sessionId: providerSessionId }
  await settleAcpSessionMigration(prepared, null, act, resume, assertCurrent)
  return { adoption, record, slot: store(prepared.args) }
}
const cases = [true, false].flatMap((e) => [true, false].map((k) => [e, k] as const))
it.each(cases)('adopts external history (explicit %s, key %s)', async (explicit, key) => {
  const a = await profile('A')
  const { external, db, log } = await history()
  await history(a.appDataDir)
  await w(a.appDataDir, db, 'stale')
  const pLog = join(a.appDataDir, log)
  await (explicit ? fs.writeFile(pLog, 'stale') : fs.rm(pLog))
  await w(external, 'settings.json', JSON.stringify(key ? { modelProvider: 'key' } : {}))
  const hint = explicit ? join(external, log) : undefined
  const { adoption, record, slot } = await adoptInto(a, 'adopted', hint)
  expect(adoption.transcriptPath).toBe(join(external, log))
  expect(record.accountHome).toEqual(a.input.accountHome)
  expect(await readAll(slot, token, db, log)).toEqual([tok('A'), 'external', 'original'])
  expect(await readAll(external, db, log)).toEqual(['external', 'original'])
  expect(await fs.readdir(external)).not.toContain('installation_id')
})
it('adopts global slot transcripts and rejects outside, invalid, or aliased roots', async () => {
  const a = await profile('A')
  const globalSlot = antigravitySessionSlotDir(dataDirectory, 'global-chat')
  const { db, log } = await history(globalSlot)
  const globalLog = join(globalSlot, log)
  const { adoption, record, slot } = await adoptInto(a, 'from-global', globalLog)
  expect(adoption.transcriptPath).toBe(globalLog)
  expect(record.accountHome).toEqual(a.input.accountHome)
  expect(await readAll(slot, token, db, log)).toEqual([tok('A'), 'external', 'original'])
  expect(await read(globalSlot, db)).toBe('external')
  const out = join(dataDirectory, 'outside')
  const inv = join(dataDirectory, 'agy-sessions/not-a-slot')
  await Promise.all([history(out), history(inv)])
  const linkSlot = antigravitySessionSlotDir(dataDirectory, 'escape-slot')
  const linkLogs = join(linkSlot, 'brain/old/.system_generated/logs')
  await fs.mkdir(dirname(linkLogs), { recursive: true })
  await fs.symlink(dirname(join(out, log)), linkLogs, 'junction')
  const { admitTranscriptPath: admit, findTranscript: find } = imports.ANTIGRAVITY_TRANSCRIPT_IMPORT
  for (const p of [join(out, log), join(inv, log), join(linkSlot, log)]) {
    expect(await admit({ store: a.appDataDir, transcriptPath: p })).toBeNull()
  }
  const err = 'agent_session_identity_required'
  await expect(adoptInto(a, 'rejected', join(out, log))).rejects.toThrow(err)
  const gRoot = join(dataDirectory, 'agy-sessions')
  await fs.rename(gRoot, join(dataDirectory, 'moved'))
  await fs.symlink(join(dataDirectory, 'moved'), gRoot, 'junction')
  await expect(admit({ store: a.appDataDir, transcriptPath: globalLog })).resolves.toBeNull()
  await expect(
    find({
      store: a.appDataDir,
      providerSessionId: 'old',
      launchEnv: a.input.env,
      workspaceCwd: dataDirectory
    })
  ).resolves.toBeNull()
  await expect(adoptInto(a, 'linked', globalLog)).rejects.toThrow(err)
})
it('imports a terminal conversation from another saved account once', async () => {
  const a = await profile('A')
  const b = await profile('B')
  const { db, log, external } = await history()
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(app, 'hasAppEnvironment').mockReturnValue(true)
  const query = {
    store: join(userHome, '.gemini', 'antigravity-cli'),
    providerSessionId: 'old',
    launchEnv: b.input.env,
    workspaceCwd: dataDirectory
  }
  const found = await imports.ANTIGRAVITY_TRANSCRIPT_IMPORT.findTranscript(query)
  expect(found).toBe(join(external, log))
  expect(
    await imports.ANTIGRAVITY_TRANSCRIPT_IMPORT.admitTranscriptPath({
      store: query.store,
      transcriptPath: found!
    })
  ).toBe(found)
  const slot = await b.start('chat', 'old')
  expect(await readAll(slot, db, token)).toEqual(['external', tok('B')])
  await w(slot, db, 'updated')
  expect(await a.start('chat', 'old')).toBe(slot)
  expect(await readAll(slot, db, token)).toEqual(['updated', tok('A')])
  expect(await read(external, db)).toBe('external')
})
async function interruptCopy(src: string, dest: string, fork: boolean) {
  const script = `
    const fs = require('node:fs')
    const { join } = require('node:path')
    const { stageAntigravitySessionMigration } = require('./src/main/antigravity/antigravity-session-migration')
    const [src, dest, fork] = process.argv.slice(1)
    const brain = join(dest, 'brain')
    stageAntigravitySessionMigration(src, dest, 'P', false, process.platform, () => {
      if (!fs.existsSync(brain)) return
      const stage = fs.readdirSync(brain).find(n => n.startsWith('.orca-stage-C'))
      if (fork ? fs.existsSync(join(brain, 'C/note')) : stage) process.exit(42)
    }, fork ? ['C'] : undefined)
  `
  const args = ['--import', 'tsx', '-e', script, src, dest, fork ? 'fork' : '']
  await expect(promisify(execFile)(process.execPath, args)).rejects.toMatchObject({ code: 42 })
}
it('recovers interrupted staging and preserves existing profile children', async () => {
  const { appDataDir: dest } = await profile('A')
  const { external, db, log } = await history(undefined, 'P')
  for (const id of ['C', 'D', 'E']) {
    await put(join(external, `brain/P/.system_generated/subagents/${id}.json`), '{}')
    await put(join(external, `brain/${id}/note`), id)
  }
  const local = { 'brain/D/note': 'local', 'brain/D/extra': 'keep', 'conversations/D.db': 'D' }
  await putAll(dest, local)
  await interruptCopy(external, dest, false)
  await missing(join(dest, 'brain/C'))
  const copy = copyMod.copyPath
  vi.spyOn(copyMod, 'copyPath').mockImplementation(async (src, dst, opts) => {
    await copy(src, dst, opts)
    if (basename(src) === 'E') {
      await put(join(dest, 'brain/E/local'), 'keep')
      await put(join(external, 'brain/E/note'), 'new')
    }
  })
  await stageAntigravitySessionMigration(external, dest, 'P', false, process.platform)
  expect(await readAll(dest, db, log, 'brain/C/note')).toEqual(['external', 'original', 'C'])
  expect(await readAll(dest, ...Object.keys(local))).toEqual(['local', 'keep', 'D'])
  expect(await read(dest, 'brain/E/local')).toBe('keep')
  await missing(join(dest, 'brain/E/note'))
  expect((await fs.readdir(join(dest, 'brain'))).sort()).toEqual(['C', 'D', 'E', 'P'])
})
it('refuses linked destinations without touching external history', async () => {
  const a = await profile('A')
  const { external, db, log } = await history()
  const empty = await fs.mkdtemp(join(dataDirectory, 'empty-'))
  for (const name of ['conversations', 'brain']) {
    const target = join(a.appDataDir, name)
    await fs.symlink(name === 'brain' ? join(external, name) : empty, target, 'junction')
    const before = await fs.readdir(a.appDataDir)
    await expect(
      stageAntigravitySessionMigration(external, a.appDataDir, 'old', false, process.platform)
    ).rejects.toThrow()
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
  expect(await readAll(external, db, log)).toEqual(['external', 'original'])
})
it.skipIf(process.platform === 'win32').each([true, false])(
  'shares rotating tool sign-ins across private sessions (seeded %s)',
  async (seeded) => {
    const shared = join(userHome, '.gemini', 'antigravity-cli', mcp)
    if (seeded) {
      await put(shared, 'existing')
    }
    const a = await profile('A')
    const first = await a.start('first')
    const second = await a.start('second')
    expect(await read(first, mcp)).toBe(seeded ? 'existing' : '{}\n')
    for (const dir of [a.appDataDir, first, second]) {
      expect(await fs.readlink(join(dir, mcp))).toBe(shared)
    }
    await put(`${shared}.next`, 'rotated')
    await fs.rename(`${shared}.next`, shared)
    expect(await read(second, mcp)).toBe('rotated')
    await w(first, mcp, 'updated')
    expect(await fs.readFile(shared, 'utf8')).toBe('updated')
  }
)
it.skipIf(process.platform !== 'win32').each([true, false])(
  'isolates writable MCP credentials (seeded %s)',
  async (seeded) => {
    const a = await profile('A')
    await (seeded ? w(a.appDataDir, mcp, 'canonical') : null)
    const [first, second] = [await a.start('first'), await a.start('second')]
    await putAll(first, { [mcp]: 'changed', installation_id: 'changed' })
    expect(await read(a.appDataDir, 'installation_id')).toBe(install('A'))
    for (const dir of [a.appDataDir, second]) {
      const actual = seeded ? await read(dir, mcp) : await fs.readdir(dir)
      expect(actual).toEqual(seeded ? 'canonical' : expect.not.arrayContaining([mcp]))
    }
  }
)
function cleanupFor(records: ReturnType<typeof chat>[], hasLiveChild = () => false) {
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  const c0 = { stateDirectory: dataDirectory, listRecords: () => records, hasLiveChild }
  const c1 = { ...c0, listHeldSessionIds: () => [...byId.keys(), 'unrelated'] }
  const c2 = {
    ...c1,
    getRecord: (id: string) => byId.get(id),
    logger: { warn: vi.fn(), error: vi.fn() }
  }
  return createChatFileCleanup({
    ...c2,
    serialize: (_, run) => run(),
    deleteSessionCheckpoints: async () => {}
  })
}
function afterWrite(run: (path: string) => Promise<void>) {
  const write = credentials.writeCredentialFileAtomic
  return vi.spyOn(credentials, 'writeCredentialFileAtomic').mockImplementation(async (...args) => {
    const res = await write(...args)
    await run(args[0])
    return res
  })
}
it('restores unified login on mid-refresh change and strips the chat login after exit', async () => {
  const [a, b] = await Promise.all([profile('A'), profile('B')])
  const saved = JSON.stringify({ unified: true, token: { access_token: 'one' } })
  await putAll(a.appDataDir, { [unified]: saved, [marker]: '' })
  const slot = await a.start('chat')
  await put(join(slot, 'conversations/old.db'), 'history')
  await w(a.appDataDir, unified, saved.replace('one', 'two'))
  const changing = afterWrite(async (p) => {
    await (p === join(slot, unified) ? w(a.appDataDir, unified, saved) : undefined)
  })
  await expect(a.start('chat')).rejects.toThrow('login changed')
  expect(await readAll(slot, unified, marker)).toEqual([saved, ''])
  const cache = join(slot, 'cache/acp-auth-state.json')
  const sentinel = join(dataDirectory, 'sentinel')
  await fs.writeFile(sentinel, 'original')
  await linkFile(sentinel, cache)
  changing.mockRestore()
  await a.start('chat')
  await missing(cache)
  expect(await fs.readFile(sentinel, 'utf8')).toBe('original')
  expect(await b.start('chat')).toBe(slot)
  expect(await read(slot, token)).toBe(tok('B'))
  await a.start('chat')
  await fs.rm(join(slot, mcp), { force: true })
  await w(slot, mcp, 'slot-mcp')
  const host = join(userHome, '.gemini', 'antigravity-cli')
  await put(join(host, token), tok('outside'))
  const record = chat('chat')
  let live = true
  const cleanup = cleanupFor([record], () => live)
  await cleanup.chatAgentEnded(record)
  expect(await read(slot, unified)).toBe(saved)
  live = false
  await cleanup.chatAgentEnded(record)
  expect((await fs.readdir(slot)).filter((n) => n.startsWith(token))).toEqual([])
  expect(await readAll(slot, mcp, 'conversations/old.db')).toEqual(['slot-mcp', 'history'])
  await cleanup.chatForgotten(record)
  await missing(slot)
  expect(await read(host, token)).toBe(tok('outside'))
})
it('reserves a fork until cleanup, rolls back failed DB copy, and protects targets', async () => {
  const a = await profile('A')
  const { db, log } = await history()
  await a.start('parent', 'old')
  const fork = (target?: string) => a.fork('parent', target)
  const [first, next] = [await fork('child'), fork('child')]
  await first.cleanup()
  const second = await next
  await first.cleanup()
  expect(await read(store(second.args), db)).toBe('external')
  await second.cleanup()
  const occupied = await a.start('child', 'old')
  await expect(fork('child')).rejects.toThrow()
  expect(await readAll(occupied, db, log)).toEqual(['external', 'original'])
  const temp = await fork()
  await expect(temp.finalize('missing')).rejects.toThrow('Missing')
  const dir = store(temp.args)
  const sub = 'brain/P/.system_generated/subagents/C.json'
  await putAll(dir, { [sub]: '{}', 'brain/C/note': 'child' })
  const forkDb = 'conversations/P.db'
  await w(dir, forkDb, 'new')
  const dest = gate.agyProfileRoutingEnabled()
    ? join(userHome, '.gemini', 'antigravity-cli')
    : a.appDataDir
  const brain = join(dest, 'brain')
  await put(join(brain, 'C/local'), 'keep')
  await expect(temp.finalize('P')).rejects.toThrow()
  expect(await read(brain, 'C/local')).toBe('keep')
  await fs.rm(join(brain, 'C'), { recursive: true })
  vi.mocked(fs.copyFile).mockRejectedValueOnce(new Error('db-copy-failed'))
  await expect(temp.finalize('P')).rejects.toThrow('db-copy-failed')
  expect(await fs.readdir(brain)).toEqual(gate.agyProfileRoutingEnabled() ? ['old'] : [])
  await interruptCopy(dir, dest, true)
  await missing(join(dest, forkDb))
  await temp.finalize('P')
  expect(await readAll(dest, forkDb, sub, 'brain/C/note')).toEqual(['new', '{}', 'child'])
  await temp.cleanup()
})
it('removes newly copied login files when initial preparation fails verification', async () => {
  const a = await profile('A')
  await w(a.appDataDir, mcp, 'private')
  let slot = ''
  afterWrite(async (p) => {
    if (p.endsWith(token)) {
      slot = dirname(p)
      await w(a.appDataDir, token, 'changed')
    }
  })
  await expect(a.start('failed')).rejects.toThrow('login changed')
  expect((await fs.readdir(slot)).filter((n) => n.startsWith(token) || n === mcp)).toEqual([])
})

async function terminalFixture() {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await fs.realpath(process.execPath),
    version: '1.6.2',
    supportsUnified: true
  })
  const add = async (id: string, generation: number) => {
    const { profileDir, appDataDir } = await ensureAntigravityProfileDir(dataDirectory, id)
    await fs.writeFile(join(appDataDir, token), credential(id, generation), { mode: 0o600 })
    await profileAccounts().edit(({ accounts }) => ({
      accounts: [
        ...accounts,
        {
          id,
          subject: id,
          email: null,
          authMethod: 'consumer',
          needsReauth: false,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      selectedAccountId: id
    }))
    return profileDir
  }
  return { data: dataDirectory, home: userHome, external: join(userHome, '.gemini'), add }
}
it.skipIf(process.platform === 'win32')(
  'shares only terminal history across saved launches and plain agy',
  async () => {
    const { data, home, external, add } = await terminalFixture()
    const app = join(external, 'antigravity-cli')
    const launch = (id: string, user = home) =>
      resolveAgyProfileLaunch(data, `id:${id}`, [], {
        HOME: user,
        PATH: process.env.PATH,
        ORCA_AGY_LAUNCHER: process.execPath
      })
    const a = join(await add('a', 1), 'antigravity-cli')
    const b = join(await add('b', 2), 'antigravity-cli')
    await fs.mkdir(app, { recursive: true })
    await fs.mkdir(join(data, 'disk'))
    await fs.symlink(join(data, 'disk'), join(app, 'brain'))
    await launch('a')
    const before = await fs.lstat(join(a, 'conversations'))
    await launch('a', join(data, 'alternate'))
    expect((await fs.lstat(join(a, 'conversations'))).ino).toBe(before.ino)
    expect(await fs.realpath(join(a, 'conversations'))).toBe(join(app, 'conversations'))
    const db = 'conversations/old.db'
    await fs.writeFile(join(a, db), 'first')
    await fs.mkdir(join(a, 'brain', 'old'))
    await fs.mkdir(join(b, 'brain'))
    await fs.writeFile(join(b, 'brain', 'keep'), 'user data')
    await expect(launch('b')).rejects.toThrow(/brain.*not empty/)
    await expect(fs.lstat(join(b, 'conversations'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(join(b, 'brain', 'keep'), 'utf8')).toBe('user data')
    await fs.unlink(join(b, 'brain', 'keep'))
    await launch('b')
    await fs.appendFile(join(b, db), 'second')
    expect(await fs.readFile(join(app, db), 'utf8')).toBe('firstsecond')
    expect(await fs.realpath(join(b, 'brain', 'old'))).toBe(join(data, 'disk', 'old'))
    await missing(join(app, token))
    expect(await fs.readFile(join(a, token), 'utf8')).toBe(credential('a', 1))
    expect(await fs.readFile(join(b, token), 'utf8')).toBe(credential('b', 2))
  }
)
it.skipIf(process.platform === 'win32')(
  'publishes a chat copy before or after the first terminal launch',
  async () => {
    const { data, home, external, add } = await terminalFixture()
    const path = await add('a', 1)
    const accountHome = { variable: 'GEMINI_HOME', path }
    const env = { HOME: home, PATH: process.env.PATH!, ORCA_AGY_LAUNCHER: process.execPath }
    const parent = antigravitySessionSlotDir(data, 'chat')
    await fs.mkdir(join(parent, 'conversations'), { recursive: true, mode: 0o700 })
    await fs.writeFile(join(parent, 'conversations/old.db'), 'original')
    for (const id of ['first', 'second']) {
      const copy = await hooks.prepareCopyStore!({
        env,
        accountHome,
        dataDirectory: data,
        sourceSessionId: 'chat',
        providerSessionId: 'old',
        assertCurrent: () => {}
      })
      const db = `conversations/${id}.db`
      const slot = join(copy.args[1], copy.args[3])
      await fs.writeFile(join(slot, db), id)
      await copy.finalize(id)
      await copy.cleanup()
      expect(await fs.readFile(join(external, 'antigravity-cli', db), 'utf8')).toBe(id)
      await resolveAgyProfileLaunch(data, 'id:a', [], env)
      expect(await fs.readFile(join(path, 'antigravity-cli', db), 'utf8')).toBe(id)
    }
  }
)

it('checks the first private login for chats, Google method detection and pictures', async () => {
  const { antigravityAgySignIn, noteAgyLoginChanged } = await import('../antigravity-chat-route')
  const { detectAntigravityChatAuth } = await import('../antigravity-chat-auth-detect')
  const { antigravityAvatarSignIn } =
    await import('../../avatar-generation/antigravity-avatar-sign-in')
  const { data, home, external, add } = await terminalFixture()
  const env = { HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
  const check = async (ready: boolean) => {
    const config = { method: 'oauth-personal' } as const
    const detected = await detectAntigravityChatAuth({
      config: () => config,
      launchEnv: async () => ({ ...env, AGY_LLM_GATEWAY_URL: 'https://example.invalid' }),
      apiKeyStatus: async () => ({ saved: false, inEnvironment: false })
    })
    expect.soft(detected.googleSignIn.personal).toBe(ready)
    expect.soft(detected.gateway?.available).toBe(false)
    expect.soft(detected.agySignedOut).toBe(!ready)
    expect.soft(await antigravityAvatarSignIn(env)).toBe(ready ? 'ready' : 'signed-out')
    const input = {
      command: join(data, 'bin', 'agy'),
      homePath: home,
      env,
      envToDelete: [],
      stateDirectory: data,
      settings: {},
      startsProgram: false
    }
    expect.soft(await antigravityAgySignIn(input)).toBe(ready ? 'signedIn' : 'signedOut')
  }
  noteAgyLoginChanged()
  await add('first', 1)
  await check(true)
  await mk(join(external, 'antigravity-cli'))
  await fs.writeFile(join(external, 'antigravity-cli', token), credential('other'), { mode: 0o600 })
  await profileAccounts().edit((s) => ({
    accounts: s.accounts.map((a) => ({ ...a, needsReauth: true }))
  }))
  await check(false)
  const { publishAgyLoginStoreChange } = await import('../agy-login-store-snapshot')
  const { antigravityChatSignIn } = await import('../antigravity-chat-account')
  await publishAgyLoginStoreChange(undefined, () => true, { slotLogin: 'present' })
  expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
  noteAgyLoginChanged()
})

it('drops a computer login answer when a saved account is picked during detection', async () => {
  const { detectAntigravityChatAuth } = await import('../antigravity-chat-auth-detect')
  const { home, add } = await terminalFixture()
  await add('a', 1)
  await profileAccounts().select(null)
  const detected = await detectAntigravityChatAuth({
    config: () => null,
    launchEnv: async () => ({ HOME: home }),
    apiKeyStatus: async () => ({ saved: false, inEnvironment: false }),
    agyLogin: async () => {
      await profileAccounts().select('a')
      return false
    },
    agyGateway: async () => true
  })
  expect(detected.googleSignIn.personal).toBe(true)
  expect(detected.gateway?.available).toBe(false)
  expect(detected.agySignedOut).toBe(false)
})

it('keeps a rejection until a later reply or a fresh login on the same account', async () => {
  const { profileSignedOut } = await import('./agy-profile-service')
  const { profileAccepted } =
    await import('../../rate-limits/providers/antigravity/antigravity-profile-usage')
  const { selectedAgySignIn } = await import('./agy-launch-selection')
  const { home, add } = await terminalFixture()
  const dir = await add('a', 1)
  const read = () => selectedAgySignIn(home)
  await profileSignedOut('a', 3)
  expect(await read()).toBe('signedOut')
  await profileAccepted('a', 1, 2)
  expect(await read()).toBe('signedOut')
  await profileAccepted('a', 1, 4)
  expect(await read()).toBe('signedIn')
  await profileSignedOut('a', 5)
  const login = await profileAccounts().login('a')
  const file = join(dir, 'antigravity-cli', token)
  await fs.writeFile(file, credential('a', 2))
  await login.save(login.account!, login.account)
  expect(await read()).toBe('signedIn')
  const expired = JSON.parse(credential('a', 2))
  expired.token.expiry = '2020-01-01T00:00:00Z'
  await fs.writeFile(file, JSON.stringify(expired))
  expect(await read()).toBe('signedIn')
  delete expired.token.refresh_token
  await fs.writeFile(file, JSON.stringify(expired))
  expect(await read()).toBe('signedOut')
})
