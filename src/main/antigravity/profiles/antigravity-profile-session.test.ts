import * as adoptionApi from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { reserveRequestFor } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { applyAgentSessionReservation } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import { prepareAcpLaunch } from '../../acp/launch/acp-structured-launch-preparation'
import { settleAcpSessionMigration } from '../../acp/launch/acp-session-store-migration'
import { createChatFileCleanup } from '../../native-chat/chat-files/chat-file-cleanup'
import * as copyMod from '../../../shared/copy-path'
import * as dirs from '../../../shared/open-directory'
import * as stranded from '../agy-stranded-login'
import * as credentials from '../../credentials/integration-credential-file'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acpChatHomeNow } from '../../acp/launch/acp-launch-home-before-first-turn'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import * as paths from '../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { resolveAntigravityBrainDir } from '../antigravity-brain-paths'
import { prepareAntigravitySlotResumeForTerminal } from '../antigravity-session-slot-lookup'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import * as imports from '../antigravity-transcript-import'
import { antigravityProfilesRoot, ensureAntigravityProfileDir } from './antigravity-profile-paths'

vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof fs>()
  return { ...m, lstat: vi.fn(m.lstat), copyFile: vi.fn(m.copyFile) }
})
const realCopyRef = vi.hoisted((): { fn?: typeof copyMod.copyPath } => ({}))
vi.mock('../../../shared/copy-path', async (orig) => {
  const m = await orig<typeof copyMod>()
  realCopyRef.fn = m.copyPath
  return { ...m, copyPath: vi.fn(m.copyPath) }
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
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(dataDirectory)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.mocked(copyMod.copyPath).mockImplementation(realCopyRef.fn!)
  await fs.rm(dataDirectory, { recursive: true, force: true })
})
async function profile(id: string) {
  const opt = { userHome }
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(dataDirectory, id, opt)
  await putAll(appDataDir, { [token]: tok(id), installation_id: install(id) })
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
  const [first, second, bot] = await Promise.all([a.start('chat'), b.start('chat'), a.start('bot')])
  expect(first).not.toBe(second)
  expect(() => a.bound.account.environment(b.input.accountHome, {})).toThrow('profile mismatch')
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
it('copies an old conversation for chat, fork and terminal without changing the original', async () => {
  const a = await profile('A')
  const { external, db, log, resume } = await history()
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
  expect(await resume(a.profileDir, 'different')).toBe(false)
  expect(await resume(a.profileDir, 'old')).toBe(true)
  expect(await read(a.appDataDir, db)).toBe('external')
  expect((await fs.readdir(external, { recursive: true })).sort()).toEqual(before.sort())
  expect(await readAll(external, db, log)).toEqual(['external', 'original'])
  expect(await fs.readdir(external)).not.toContain('installation_id')
})
it('uses the bound profile for tool configuration, discovery and disposable naming', async () => {
  const { bound, input, profileDir } = await profile('A')
  const opts = { dataDirectory, resolveEnvironment: async () => input.env }
  const bot = chat('bot', input.accountHome)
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
  const pArgs = await listing.argsInSessionFolder!(probe.path, bound.args(launch), input.env)
  expect(store(pArgs)).toBe(probe.path)
  const folder = await fs.mkdtemp(join(dataDirectory, 'naming-'))
  const task = spec.textTaskHome(input.accountHome, folder)!
  await task.spec.account.prepare?.(input.env)
  expect(store(task.spec.args(launch))).toBe(folder)
  for (const dir of [folder, probe.path]) {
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
  const opts = { dataDirectory, userHome, filePath: join(external, log) }
  const isConversationOwned = () => false
  const resume = (profileDir: string, sessionId?: string) =>
    prepareAntigravitySlotResumeForTerminal({ ...opts, profileDir, sessionId, isConversationOwned })
  return { external, db, log, resume }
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
  const bSlot = await (await profile('B')).start('b-chat')
  const { log: bRel } = await history(bSlot, 'only-b')
  const [bLog, gRoot] = [join(bSlot, bRel), join(dataDirectory, 'agy-sessions')]
  await fs.rm(gRoot, { recursive: true, force: true })
  await fs.symlink(dirname(bSlot), gRoot, 'junction')
  for (const p of [bLog, join(gRoot, basename(bSlot), bRel)]) {
    expect(await admit({ store: a.appDataDir, transcriptPath: p })).toBeNull()
  }
  const q0 = { providerSessionId: 'only-b', store: a.appDataDir }
  expect(await find({ ...q0, launchEnv: a.input.env, workspaceCwd: dataDirectory })).toBeNull()
  await expect(adoptInto(a, 'linked-b', bLog, 'only-b')).rejects.toThrow(err)
  const rv = { ...a.input, sessionId: 'reval-b', resumeNativeId: 'only-b', adoptedTranscript: bLog }
  await expect(a.bound.prepareSessionStore!(rv)).rejects.toThrow('Missing adopted Antigravity')
})
it('preserves profile child brains and stages privately across copy errors and retries', async () => {
  const [a, b, c] = await Promise.all([profile('A'), profile('B'), profile('C')])
  const { external, db, resume } = await history(undefined, 'P')
  const [cNote, dNote] = ['brain/C/note.txt', 'brain/D/note.txt']
  for (const k of ['C', 'D']) {
    await put(join(external, `brain/P/.system_generated/subagents/${k}.json`), '{}')
    await put(join(external, `brain/${k}/note.txt`), `external-${k}`)
  }
  const d = a.appDataDir
  await put(join(d, 'conversations/C.db'), 'profile-C-db')
  await putAll(d, { [cNote]: 'profile-C', 'brain/C/extra.txt': 'keep' })
  expect(await resume(a.profileDir, 'P')).toBe(true)
  const got = await readAll(d, db, dNote, cNote, 'brain/C/extra.txt', 'conversations/C.db')
  expect(got).toEqual(['external', 'external-D', 'profile-C', 'keep', 'profile-C-db'])
  const [realCopy, copySpy] = [realCopyRef.fn!, vi.mocked(copyMod.copyPath)]
  const noStage = async (dir: string) =>
    expect((await fs.readdir(dir)).filter((n) => n.startsWith('.orca-stage-'))).toEqual([])
  const onChildC = (fn: typeof copyMod.copyPath) => {
    let hit = false
    copySpy.mockImplementation(async (s, dst, o) =>
      !hit && s.endsWith(`${sep}C`) ? ((hit = true), fn(s, dst, o)) : realCopy(s, dst, o)
    )
  }
  const [bC, cC] = [join(b.appDataDir, 'brain/C'), join(c.appDataDir, 'brain/C')]
  onChildC(() => Promise.reject(new Error('copy-interrupted')))
  await expect(resume(b.profileDir, 'P')).rejects.toThrow('copy-interrupted')
  await missing(bC)
  await noStage(dirname(bC))
  expect(await resume(b.profileDir, 'P')).toBe(true)
  expect(await readAll(b.appDataDir, db, cNote)).toEqual(['external', 'external-C'])
  onChildC(async (s, dst, o) => {
    await realCopy(s, dst, o)
    await (dst === cC ? fs.rename(dst, `${dst}.aside`) : undefined)
    await put(join(cC, 'local.txt'), 'concurrent')
    await put(join(external, cNote), 'external-C-v2')
  })
  expect(await resume(c.profileDir, 'P')).toBe(true)
  expect(await read(c.appDataDir, 'brain/C/local.txt')).toBe('concurrent')
  await missing(join(cC, 'note.txt'))
  await noStage(dirname(cC))
})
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
  expect(await readAll(external, db, log)).toEqual(['external', 'original'])
})
it.each([true, false])('isolates writable MCP credentials (seeded %s)', async (seeded) => {
  const a = await profile('A')
  await (seeded ? w(a.appDataDir, mcp, 'canonical') : null)
  const [first, second] = [await a.start('first'), await a.start('second')]
  await putAll(first, { [mcp]: 'changed', installation_id: 'changed' })
  expect(await read(a.appDataDir, 'installation_id')).toBe(install('A'))
  for (const dir of [a.appDataDir, second]) {
    const actual = seeded ? await read(dir, mcp) : await fs.readdir(dir)
    expect(actual).toEqual(seeded ? 'canonical' : expect.not.arrayContaining([mcp]))
  }
})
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
it.each([100, 1000])('only probes inventoried profile slots for %i chats', async (length) => {
  const cleanup = cleanupFor(Array.from({ length }, (_, i) => chat(String(i))))
  const [root, stat] = [antigravityProfilesRoot(dataDirectory), vi.mocked(fs.lstat)]
  const inSlots = (p: string) => dirname(p).endsWith(`${sep}agy-sessions`)
  const sweep = async (...matches: string[]) => {
    stat.mockClear()
    expect((await cleanup.sweep()).failed).toBe(0)
    const probes = stat.mock.calls.filter(([, o]) => !o).map(([p]) => String(p))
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
    const res = await write(...args)
    await run(args[0])
    return res
  })
}
it('restores unified login on mid-refresh change and strips retired slots after exit', async () => {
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
  const [other, open] = [await b.start('chat'), dirs.openDirectory]
  vi.spyOn(dirs, 'openDirectory').mockImplementation((p) =>
    p === dirname(slot) ? Promise.reject(new Error('listing failed')) : open(p)
  )
  await cleanupFor([chat('chat')]).sweep()
  expect(await fs.readdir(slot)).not.toContain(unified)
  expect(await fs.readdir(other)).not.toContain(token)
  await Promise.all([a.start('chat'), b.start('chat')])
  await Promise.all([w(slot, mcp, 'slot-mcp'), w(b.appDataDir, mcp, 'canonical-mcp')])
  await linkFile(join(b.appDataDir, mcp), join(other, mcp))
  await fs.mkdir(join(slot, `${token}.x.tmp`))
  const publish = vi.spyOn(stranded, 'publishStrandedAgyLogin')
  const record = chat('chat', b.input.accountHome)
  let live = true
  const cleanup = cleanupFor([record], () => live)
  await cleanup.chatAgentEnded(record)
  expect(await read(slot, unified)).toBe(saved)
  live = false
  await cleanup.chatAgentEnded(record)
  expect((await fs.readdir(slot)).filter((n) => n.startsWith(token))).toEqual([`${token}.x.tmp`])
  expect(await readAll(slot, mcp, 'conversations/old.db')).toEqual(['slot-mcp', 'history'])
  const otherFiles = await fs.readdir(other)
  expect(otherFiles).not.toContain(token)
  expect(otherFiles).not.toContain(mcp)
  expect(await read(b.appDataDir, mcp)).toBe('canonical-mcp')
  await cleanup.chatForgotten(record)
  await Promise.all([missing(other), missing(slot)])
  expect(publish).not.toHaveBeenCalled()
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
  await put(join(dir, 'brain/new/.system_generated/subagents/C.json'), '{}')
  await w(dir, 'conversations/new.db', 'new')
  const canonical = join(a.appDataDir, 'brain/C')
  await fs.mkdir(canonical, { recursive: true })
  await expect(temp.finalize('new')).rejects.toThrow()
  await fs.mkdir(join(dir, 'brain/C'))
  await expect(temp.finalize('new')).rejects.toThrow()
  expect(await fs.readdir(dirname(canonical))).toEqual(['C'])
  await fs.rmdir(canonical)
  vi.mocked(fs.copyFile).mockRejectedValueOnce(new Error('db-copy-failed'))
  await expect(temp.finalize('new')).rejects.toThrow('db-copy-failed')
  expect(await fs.readdir(dirname(canonical))).toEqual([])
  await temp.finalize('new')
  expect(await read(a.appDataDir, 'conversations/new.db')).toBe('new')
  expect((await fs.readdir(dirname(canonical))).sort()).toEqual(['C', 'new'])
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
