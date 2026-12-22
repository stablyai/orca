import { seedAntigravityProfile } from './antigravity-profile-setup'
import { lock } from '../../../shared/filesystem/file-lock'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import * as paths from './antigravity-profile-paths'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import * as signIn from '../antigravity-chat-sign-in'
import { parseAntigravityNativeCredential as parse } from '../native-credential-codec'
import { publishPosixCredentialFile } from '../native-file-credential-publish'
import * as files from '../native-file-credentials'
import * as profileLogin from './antigravity-profile-login'
import type { ManagedAntigravityAccount as Account } from './antigravity-profile-login'

const { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } = fs
const { readAntigravityCredentialFile: readRaw } = files
const posixIt = it.skipIf(process.platform === 'win32')
type Spec = { args: string[]; env: Record<string, string> }
const spawn = vi.hoisted(() => vi.fn<(spec: Spec) => unknown>())
vi.mock('@orca/process-host', () => ({ spawnProcess: spawn }))
const probeCapability = vi.hoisted(() => vi.fn<() => Promise<unknown>>())
vi.mock('./agy-isolation-capability', () => ({ probeAgyIsolationCapability: probeCapability }))
const fail = vi.hoisted(() => ({ discard: 0, held: 0, save: 0, archive: 0, temp: 0, mkdir: '' }))
const locked = new Set<string>()
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>()
  const put = async (dir: string, moved?: string) => {
    await (moved ? real.rename(dir, join(home, moved)) : undefined)
    await real.mkdir(dir, { mode: 0o700 })
    await real.writeFile(join(dir, 'keep'), 'existing')
  }
  const hit = (path: string) => path.endsWith(cli) && path.includes('.login-')
  return {
    ...real,
    lstat: async (path: string, options?: Parameters<typeof real.lstat>[1]) => {
      const eio = path.endsWith(cli) ? 'child-eio' : 'outer-eio'
      if (path.includes('.login-') && fail.mkdir === eio) {
        fail.mkdir = ''
        throw Object.assign(new Error('io'), { code: 'EIO' })
      }
      const info = await real.lstat(path, options)
      if (fail.mkdir === 'child' && hit(path)) {
        fail.mkdir = ''
        await put(path, 'replaced-cli')
      }
      return info
    },
    mkdir: async (path: string, options: Parameters<typeof real.mkdir>[1]) => {
      if (fail.mkdir === 'eexist' && hit(path)) {
        await put(path)
      } else if ((fail.mkdir === 'enospc' || fail.mkdir === 'replace') && hit(path)) {
        await (fail.mkdir === 'replace' ? put(dirname(path), 'replaced-login') : undefined)
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
      }
      return real.mkdir(path, options)
    },
    rename: async (source: string, target: string) => {
      if (locked.has(token) && (target.endsWith('.held') || target.endsWith(token))) {
        throw new Error('locked')
      }
      if (source === saved[0]?.profileDir && target.includes('.discard-')) {
        await expect(lock(source)).rejects.toMatchObject({ code: 'ELOCKED' })
      }
      await real.rename(source, target)
    },
    link: async (source: string, target: string) => {
      if (fail.archive && target.endsWith('.conflict')) {
        throw Object.assign(new Error('archive'), { code: 'EACCES' })
      }
      await real.link(source, target)
      await (fail.archive && target.endsWith(token) ? displaced?.write('mutation') : undefined)
    },
    rm: async (path: string, options: Parameters<typeof real.rm>[1]) => {
      if (fail.temp > 0 && path.endsWith('.tmp')) {
        fail.temp -= 1
        throw Object.assign(new Error('temp unlink failed'), { code: 'EACCES' })
      }
      const hitHeld = fail.held && path.endsWith('.held')
      if (hitHeld || (fail.discard && path.includes('.discard-')) || locked.has(path)) {
        throw new Error('locked')
      }
      return real.rm(path, options)
    }
  }
})
let displaced: fs.FileHandle | undefined
let home: string, external: string, userDataDir: string, profiles: string
let snapshot: string[]
let saved: Account[]
const [cli, token] = ['antigravity-cli', 'antigravity-oauth-token']
const [owner, email] = ['client', 'one@example.org']
const installation = '12345678-1234-4567-89ab-123456789012'
const oldGrant = () => credential('one', email, 'old')
const read = (path: string, ...parts: string[]) => readFile(join(path, ...parts), 'utf8')
const json = async (path: string, ...parts: string[]) => JSON.parse(await read(path, ...parts))
const phase = () => signIn.readAntigravityChatSignInStatus(owner).flow?.phase
const credential = (sub = 'one', email = 'one@example.org', access = 'new') => {
  const body = JSON.stringify({ iss: 'accounts.google.com', sub, email, email_verified: true })
  const claims = Buffer.from(body).toString('base64url')
  return JSON.stringify({ access_token: access, id_token: `header.${claims}.signature` })
}
async function externalState() {
  const files = ['', ...(await readdir(external, { recursive: true }))].sort()
  return Promise.all(
    files.map(async (path) => {
      const info = await stat(join(external, path), { bigint: true })
      return [path, info.ino, info.ctimeNs, info.size].join(':')
    })
  )
}
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  home = await mkdtemp(join(tmpdir(), 'agy-private-'))
  external = join(home, '.gemini')
  userDataDir = join(home, 'data')
  profiles = join(userDataDir, 'antigravity-profiles')
  saved = []
  probeCapability.mockReset().mockResolvedValue({
    status: 'supported',
    binaryPath: 'agy',
    version: '1.5.30',
    supportsUnified: true
  })
  Object.assign(fail, { discard: 0, held: 0, save: 0, archive: 0, temp: 0, mkdir: '' })
  locked.clear()
  const cfg = join(external, 'config')
  await mkdir(join(external, cli), { recursive: true })
  await mkdir(join(cfg, 'skills', 'demo'), { recursive: true })
  await writeFile(join(external, cli, token), 'outside')
  await writeFile(join(cfg, 'skills', 'demo', 'SKILL.md'), 'instructions')
  await writeFile(join(cfg, 'hooks.json'), '{"user":{}}')
  await writeFile(join(cfg, 'config.json'), '{"gateway":{"url":"private"},"theme":"light"}')
  const settings = '{"auth":{"type":"custom"},"modelProvider":"other","model":"saved"}'
  await writeFile(join(external, cli, 'settings.json'), settings)
  await writeFile(join(external, cli, 'mcp_oauth_tokens.json'), '{}')
  snapshot = await externalState()
})
afterEach(async () => {
  vi.restoreAllMocks()
  spawn.mockReset()
  try {
    expect(await externalState()).toEqual(snapshot)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
function nextChild() {
  const started = Promise.withResolvers<Spec>()
  const stopped = Promise.withResolvers<void>()
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: () => stopped.resolve()
  })
  spawn.mockImplementationOnce((spec) => {
    started.resolve(spec)
    return child
  })
  return { child, started: started.promise, stopped: stopped.promise }
}
function profile(account?: Account): profileLogin.ProfileLogin {
  return {
    userDataDir,
    account,
    read: async (id) => saved.findLast((row) => row.id === id),
    save: async (row) =>
      fail.save ? Promise.reject(new SyntaxError('SECRET_VALUE')) : void saved.push(row)
  }
}
function start(account?: Account) {
  const env = {
    HOME: home,
    USERPROFILE: home,
    GEMINI_HOME: external,
    AGY_ADC_AUTH: '1',
    GEMINI_API_KEY: 'private',
    GOOGLE_APPLICATION_CREDENTIALS: 'private',
    HTTPS_PROXY: 'proxy',
    SSL_CERT_FILE: 'ca'
  }
  return signIn.startAntigravityChatSignIn(
    { profile: profile(account), agy: async () => ({ command: 'agy', env }), signedIn: () => {} },
    owner
  )
}
async function begin(account?: Account) {
  const pending = nextChild()
  const { flowId } = start(account)
  const spec = await Promise.race([
    pending.started,
    signIn.antigravitySignInReleased()!.then(() => {
      throw new Error(JSON.stringify(signIn.readAntigravityChatSignInStatus(owner)))
    })
  ])
  return { ...pending, flowId, ...spec, dir: spec.env.GEMINI_HOME }
}
async function add() {
  expect(await finish(await begin(), oldGrant())).toBe('signedIn')
  return saved[0]
}
it('publishes only verified metadata and private config after scoped fallback', async () => {
  await writeFile(join(external, cli, 'installation_id'), installation)
  snapshot = await externalState()
  const { child, dir, env, args } = await begin()
  expect(args).toEqual(['--gemini_dir', dir, '--app_data_dir', cli, 'login', '--no-browser'])
  expect(env).toEqual({
    HOME: home,
    USERPROFILE: home,
    GEMINI_HOME: dir,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    HTTPS_PROXY: 'proxy',
    SSL_CERT_FILE: 'ca'
  })
  expect(await readdir(join(dir, cli))).not.toContain(token)
  expect(await read(dir, cli, 'installation_id')).toBe(installation)
  expect(await read(dir, 'config', 'skills', 'demo', 'SKILL.md')).toBe('instructions')
  expect(await read(dir, 'config', 'hooks.json')).toBe('{"user":{}}')
  expect(await json(dir, 'config', 'config.json')).toEqual({ theme: 'light' })
  expect(await json(dir, cli, 'settings.json')).toEqual({ model: 'saved' })
  const fallback = nextChild()
  child.stderr.write('unknown command "login"\n')
  child.emit('close', 1, null)
  const fallbackArgs = (await fallback.started).args
  expect(fallbackArgs).toEqual(['acp', '--gemini-dir', dir, '--app-data-dir', cli, '--login'])
  expect(saved).toEqual([])
  await writeFile(join(dir, cli, `${token}-unified-session`), '')
  const unified = JSON.stringify({ unified: true, token: JSON.parse(credential()) })
  await writeFile(join(dir, cli, `${token}-unified`), unified)
  fallback.child.emit('close', 0, null)
  await signIn.antigravitySignInReleased()
  const { id, profileDir } = saved[0]
  expect(saved).toEqual([{ id, profileDir, email, subject: 'one', needsReauth: false }])
  expect(profileDir).toBe(join(profiles, id))
  expect(dir).not.toBe(profileDir)
})
it.each([false, true])('waits for child exit on cancel (reauth %s)', async (reauth) => {
  const row = reauth ? await add() : undefined
  const { dir, flowId, child, stopped } = await begin(row)
  await writeFile(join(dir, cli, token), credential())
  const cancelled = signIn.cancelAntigravityChatSignIn(owner, flowId)
  await stopped
  expect(await read(dir, cli, token)).toBe(credential())
  child.emit('close', null, 'SIGTERM')
  await cancelled
  expect(phase()).toBe('cancelled')
  expect(await readdir(profiles)).toEqual(row ? [row.id] : [])
  expect(saved).toHaveLength(row ? 1 : 0)
  expect(row ? await read(row.profileDir, cli, token) : oldGrant()).toBe(oldGrant())
})
it.each(['failure', 'missing', 'subject', 'email', 'success'])(
  'reauth %s preserves private state and commits only a matching login',
  async (outcome) => {
    const row = await add()
    const app = join(row.profileDir, cli)
    await writeFile(join(app, 'settings.json'), 'local edit')
    await writeFile(join(app, 'installation_id'), installation)
    const { dir, child } = await begin(row)
    expect(dir).not.toBe(row.profileDir)
    expect(await read(dir, cli, 'installation_id')).toBe(installation)
    if (outcome !== 'missing') {
      const sub = outcome === 'subject' ? 'other' : 'one'
      const address = outcome === 'email' ? 'other@example.org' : email
      await writeFile(join(dir, cli, token), credential(sub, address))
    }
    child.emit('close', outcome === 'failure' ? 1 : 0, null)
    await signIn.antigravitySignInReleased()
    expect(phase()).toBe(outcome === 'success' ? 'signedIn' : 'failed')
    expect(await readdir(profiles)).toEqual([row.id])
    expect(await read(app, 'settings.json')).toBe('local edit')
    expect(await read(app, token)).toBe(outcome === 'success' ? credential() : oldGrant())
  }
)
it('keeps vault-only rows disconnected and refuses an occupied target', async () => {
  const old = { id: 'legacy', email, subject: 'one', credentials: 'vault secret' }
  const row = profileLogin.disconnectedAntigravityAccount(userDataDir, old)
  expect(row).not.toHaveProperty('credentials')
  expect(row.needsReauth).toBe(true)
  saved.push(row)
  await mkdir(row.profileDir, { recursive: true, mode: 0o700 })
  await writeFile(join(row.profileDir, 'keep'), 'existing')
  start(row)
  await signIn.antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await read(row.profileDir, 'keep')).toBe('existing')
  expect(saved).toEqual([row])
})
posixIt('skips a skill link to a login without losing the account', async () => {
  await symlink(join(external, cli, token), join(external, 'config', 'skills', 'demo', 'link'))
  snapshot = await externalState()
  const dir = await paths.reserveAntigravityProfile(userDataDir, home)
  await seedAntigravityProfile(dir.dir, home, new AbortController().signal, dir.assertReserved)
  expect(await readdir(join(dir.dir, 'config', 'skills', 'demo'))).toEqual(['SKILL.md'])
})
function direct(
  opts: profileLogin.ProfileLogin,
  login: (dir: string) => Promise<null>,
  run = profileLogin.runProfileLogin
) {
  const env = { HOME: home, USERPROFILE: home }
  const step = (_: string, __: Record<string, string>, dir: string) => login(dir)
  return run(opts, { command: 'agy', env }, new AbortController().signal, step, () => {})
}
it('retries a disconnected login after a crash without cleanup by the previous owner', async () => {
  const legacy = { id: 'retry', email, subject: 'one' }
  const row = profileLogin.disconnectedAntigravityAccount(userDataDir, legacy)
  saved.push(row)
  fail.save = 1
  expect(await finish(await begin(row))).toBe('failed')
  expect(await readdir(profiles)).toEqual([])
  fail.save = 0
  const started = Promise.withResolvers<string>()
  void direct(profile(row), async (dir) => {
    started.resolve(dir)
    return new Promise(() => {})
  })
  const abandoned = await started.promise
  expect(await readdir(profiles)).not.toContain(row.id)
  vi.resetModules()
  const restarted = await import('./antigravity-profile-login')
  const options = profile(row)
  let offline = false
  options.read = async () => (offline ? Promise.reject(new Error('offline')) : row)
  options.save = async () => {
    await expect(lock(row.profileDir)).rejects.toMatchObject({ code: 'ELOCKED' })
    offline = true
    throw new Error('interrupted')
  }
  const login = async (dir: string) => {
    await writeFile(join(dir, cli, token), credential())
    return null
  }
  await expect(direct(options, login, restarted.runProfileLogin)).rejects.toThrow('interrupted')
  expect(await read(row.profileDir, cli, token)).toBe(credential())
  expect(await readdir(abandoned)).toContain(cli)
  const marker = join(row.profileDir, '.orca-pending-commit.json')
  expect(JSON.parse(await readFile(marker, 'utf8'))).toMatchObject({ accountId: row.id })
  await writeFile(marker, JSON.stringify({ accountId: 'wrong' }))
  start(row)
  await signIn.antigravitySignInReleased()
  expect(phase()).toBe('failed')
  await writeFile(marker, JSON.stringify({ accountId: row.id }))
  expect(await finish(await begin(row))).toBe('signedIn')
  expect(await readdir(row.profileDir)).not.toContain('.orca-pending-commit.json')
  expect(saved.at(-1)?.needsReauth).toBe(false)
})
async function finish(flow: Awaited<ReturnType<typeof begin>>, contents = credential()) {
  await writeFile(join(flow.dir, cli, token), contents)
  flow.child.emit('close', 0, null)
  await signIn.antigravitySignInReleased()
  return phase()
}
it.each(['token', 'marker', 'removal', 'revision'])(
  'rejects stale reauth after %s changes',
  async (change) => {
    const row = await add()
    const path = join(row.profileDir, cli, token)
    const pending = await begin(row)
    await (change === 'token' ? writeFile(path, credential('one', email, 'newer')) : undefined)
    await (change === 'marker' ? writeFile(`${path}-unified-session`, '') : undefined)
    saved = change === 'revision' ? [{ ...row, updatedAt: 10 }] : change === 'removal' ? [] : saved
    const before = await readFile(path, 'utf8')
    expect(await finish(pending)).toBe('failed')
    expect(await readFile(path, 'utf8')).toBe(before)
    expect(saved.length).toBe(change === 'removal' ? 0 : 1)
  }
)
it('learns a verified subject once and refuses a shared email with another subject', async () => {
  const label = JSON.stringify({ access_token: 'old', id_token_email: email })
  expect(await finish(await begin(), label)).toBe('failed')
  const row = await add()
  saved[0] = { ...row, subject: null }
  const path = join(row.profileDir, cli, token)
  await writeFile(path, label)
  locked.add(token)
  expect(await finish(await begin(saved[0]))).toBe('failed')
  locked.clear()
  expect(await readFile(path, 'utf8')).toBe(label)
  expect(saved).toHaveLength(1)
  fail.save = 1
  expect(await finish(await begin(saved[0]))).toBe('failed')
  expect(await readFile(path, 'utf8')).toBe(label)
  expect(saved).toEqual([{ ...row, subject: null }])
  const seen = [vi.mocked(console.warn).mock.calls, signIn.readAntigravityChatSignInStatus(owner)]
  expect(JSON.stringify(seen)).not.toContain('SECRET_VALUE')
  fail.save = 0
  expect(await finish(await begin(saved[0]), label)).toBe('failed')
  expect(await finish(await begin(saved[0]))).toBe('signedIn')
  expect(saved[1].subject).toBe('one')
  expect(await finish(await begin(saved[1]), credential('two', email, 'second'))).toBe('failed')
  expect(await read(saved[0].profileDir, cli, token)).toBe(credential())
})
it.each(['"ACCESS_TOKEN":"other"', '"refresh_token":"a","Refresh_Token":"b"'])(
  'rejects ambiguous grants with %s',
  async (fields) => {
    expect(await finish(await begin(), credential().replace('{', `{${fields},`))).toBe('failed')
    expect(saved).toEqual([])
  }
)
posixIt('recovers a displaced grant and tolerates held cleanup failure', async () => {
  const row = await add()
  const app = join(row.profileDir, cli)
  const stage = join(app, '.orca-credential-switch')
  await mkdir(stage, { mode: 0o700 })
  const prefix = join(stage, `${token}.0123456789abcdef`)
  await writeFile(`${prefix}.tmp`, credential(), { mode: 0o600 })
  await rename(join(app, token), `${prefix}.held`)
  const pending = await begin(row)
  fail.held = 1
  expect(await finish(pending)).toBe('signedIn')
  expect(await read(app, token)).toBe(credential())
  expect((await readdir(stage)).some((name) => name.endsWith('.held'))).toBe(true)
})
posixIt('reports a denied conflict archive after publication', async () => {
  const row = await add()
  displaced = await fs.open(join(row.profileDir, cli, token), 'r+')
  try {
    fail.archive = 1
    expect(await finish(await begin(row))).toBe('failed')
    expect(await read(row.profileDir, cli, token)).toBe(credential())
  } finally {
    await displaced.close()
  }
})
it('reclaims retired profiles beyond a locked prefix', async () => {
  const row = await add()
  fail.discard = 1
  expect(await finish(await begin(row))).toBe('signedIn')
  fail.discard = 0
  for (let i = 0; i < 115; i++) {
    const dir = await mkdtemp(join(profiles, '.login-'))
    await rename(dir, `${dir}.discard-${await paths.profileDirectoryIdentity(dir)}`)
  }
  for (const name of (await readdir(profiles)).filter((n) => n !== row.id).slice(0, 16)) {
    locked.add(join(profiles, name))
  }
  for (let i = 0; i < 8; i++) {
    await paths.ensureAntigravityProfileDir(userDataDir, row.id)
  }
  expect(await readdir(profiles)).toHaveLength(17)
})
it('keeps secrets out of config and skill snapshots', async () => {
  const config = join(external, 'config')
  const demo = join(config, 'skills', 'demo')
  const mcp = JSON.parse(
    '{"mcpServers":{"query":{"url":"https://example.org/mcp?access_token=DEMO",' +
      '"encoded":"https://example.org/mcp?access%5Ftoken=DEMO",' +
      '"client":"https://example.org/mcp?client_secret=DEMO",' +
      '"api":"https://example.org/mcp?api-key=DEMO","args":["--header","Cookie: sid=DEMO"]},' +
      '"demo":{"command":"demo","args":["Bearer secret"],"url":"https://user:pass@example.org",' +
      '"env":{"KEY":"secret"},"headers":{"Authorization":"secret"},' +
      '"httpHeaders":{"Authorization":"secret"}}}}'
  )
  mcp.mcpServers.nested = Array.from({ length: 50 }).reduce((args) => ({ args }), 'safe')
  await writeFile(join(config, 'mcp_config.json'), JSON.stringify(mcp))
  const secrets = '{"client_secret":"secret","nested":{"password":"secret","auth-token":"secret"}}'
  await writeFile(join(config, 'config.json'), secrets)
  for (const name of ['.env.local', 'secret.key', 'service-account.json', 'data.json']) {
    await writeFile(join(demo, name), '{"private_key":"private"}')
  }
  await writeFile(join(demo, 'keyring.json'), '{"headers":{"Cookie":"sid=DEMO"}}')
  snapshot = await externalState()
  const stringify = vi.spyOn(JSON, 'stringify')
  const pending = await begin()
  expect(stringify.mock.results.filter((r) => r.value?.includes('"safe"'))).toHaveLength(1)
  stringify.mockRestore()
  const dest = join(pending.dir, 'config')
  expect(await json(dest, 'mcp_config.json')).toEqual({
    mcpServers: { query: {}, demo: { command: 'demo' }, nested: expect.any(Object) }
  })
  expect(await json(dest, 'config.json')).toEqual({ nested: {} })
  expect(await readdir(join(dest, 'skills', 'demo'))).toEqual(['SKILL.md'])
  await finish(pending)
})
it.each(['credential', 'configuration'])('sanitizes malformed %s', async (kind) => {
  const invalid = '{"x":SECRET_VALUE}'
  if (kind === 'configuration') {
    await writeFile(join(external, cli, 'settings.json'), invalid)
    snapshot = await externalState()
    start()
    await signIn.antigravitySignInReleased()
  } else {
    await finish(await begin(), invalid)
  }
  const err = signIn.readAntigravityChatSignInStatus(owner).flow?.error
  expect(err).toBe('Google sign-in for Antigravity failed. Start sign-in again.')
  expect(vi.mocked(console.warn).mock.calls.flat().join()).not.toContain('SECRET_VALUE')
})
it('does not release a different target or a child that failed to terminate', async () => {
  const row = await add()
  const pending = await begin(row)
  expect(() => start()).toThrow('in progress')
  const cancelled = signIn.cancelAntigravityChatSignIn(owner, pending.flowId)
  await pending.stopped
  pending.child.emit('error', new Error('kill failed'))
  expect(await readdir(pending.dir)).toContain(cli)
  pending.child.emit('close', null, 'SIGKILL')
  await cancelled
  expect(await readdir(profiles)).toEqual([row.id])
})
it('rejects a staged grant replaced before publication', async () => {
  const row = await add()
  let staged = ''
  const options = profile(row)
  options.read = async () => {
    if (staged) {
      await writeFile(staged, credential('other'))
    }
    return row
  }
  const login = async (dir: string) => {
    staged = join(dir, cli, token)
    await writeFile(staged, credential())
    return null
  }
  await expect(direct(options, login)).rejects.toThrow('login changed')
  expect(await read(row.profileDir, cli, token)).toBe(oldGrant())
})
it('cleans up failed reservation setup and leaves replaced directories untouched', async () => {
  const reserve = () => paths.reserveAntigravityProfile(userDataDir, home)
  for (const mode of ['enospc', 'outer-eio', 'child-eio']) {
    fail.mkdir = mode
    await expect(reserve()).rejects.toMatchObject({ code: mode === 'enospc' ? 'ENOSPC' : 'EIO' })
    expect(await readdir(profiles)).toEqual([])
  }
  for (const [mode, err, parts] of [
    ['replace', { code: 'ENOSPC' }, ['keep']],
    ['eexist', { code: 'EEXIST' }, [cli, 'keep']],
    ['child', { message: /replaced/ }, [cli, 'keep']]
  ] as const) {
    fail.mkdir = mode
    await expect(reserve()).rejects.toMatchObject(err)
    const entries = await readdir(profiles)
    expect(entries).toEqual([expect.stringMatching(/^\.login-(?!.*\.discard-)/)])
    expect(await read(profiles, entries[0], ...parts)).toBe('existing')
    await rm(join(profiles, entries[0]), { recursive: true, force: true })
  }
  fail.mkdir = ''
  const pending = await begin()
  await rename(pending.dir, join(home, 'moved'))
  await mkdir(pending.dir, { mode: 0o700 })
  await writeFile(join(pending.dir, 'keep'), 'existing')
  pending.child.emit('close', 0, null)
  await signIn.antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await read(pending.dir, 'keep')).toBe('existing')
})
posixIt.each(['missing', 'empty', 'populated'] as const)(
  'aborts before linking when lease expires during beforeWrite (%s)',
  async (kind) => {
    const dir = await mkdtemp(join(home, `lease-${kind}-`))
    const path = join(dir, token)
    const initial = kind === 'populated' ? oldGrant() : kind === 'empty' ? '' : null
    await (initial !== null ? writeFile(path, initial, { mode: 0o600 }) : undefined)
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now')
    const expected = kind === 'populated' ? initial : null
    const hook = async () => void spy.mockReturnValue(now + 10_000)
    const write = publishPosixCredentialFile(path, credential(), expected, readRaw, parse, hook)
    await expect(write).rejects.toThrow('changed during selection')
    spy.mockRestore()
    expect(await readFile(path, 'utf8').catch(() => null)).toBeNull()
    const recovered = await files.createAntigravityFileCredentialBackend(path).read()
    const actual = await readFile(path, 'utf8').catch(() => null)
    expect([recovered?.contents ?? null, actual]).toEqual([expected, initial])
    expect(await readdir(join(dir, '.orca-credential-switch'))).toEqual([])
  }
)
posixIt('retries temp unlink after link and never reports a 2-link commit as success', async () => {
  const row = await add()
  const path = join(row.profileDir, cli, token)
  const label = JSON.stringify({ access_token: 'old', id_token_email: email })
  saved[0] = { ...row, subject: null }
  await writeFile(path, label, { mode: 0o600 })
  fail.temp = 1
  fail.save = 1
  expect(await finish(await begin(saved[0]))).toBe('failed')
  expect([await readFile(path, 'utf8'), (await stat(path)).nlink]).toEqual([label, 1])
  fail.save = 0
  fail.temp = 10
  expect(await finish(await begin(saved[0]))).toBe('failed')
  expect(fail.temp).toBeLessThanOrEqual(7)
  fail.temp = 0
  const recovered = await files.createAntigravityFileCredentialBackend(path).read()
  expect([recovered?.contents, (await stat(path)).nlink]).toEqual([credential(), 1])
})

it('surfaces an actionable update error for unsupported agy versions while sanitizing other failures', async () => {
  const row = profileLogin.disconnectedAntigravityAccount(userDataDir, {
    id: 'reauth',
    email,
    subject: 'one'
  })
  saved.push(row)
  probeCapability.mockResolvedValue({ status: 'unsupported-version', version: '1.5.14' })

  start(row)
  await signIn.antigravitySignInReleased()
  expect(signIn.readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error: 'Update agy to 1.5.16+ to sign in (found 1.5.14).'
  })

  start()
  await signIn.antigravitySignInReleased()
  expect(signIn.readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error: 'Update agy to 1.5.16+ to add accounts (found 1.5.14).'
  })
  expect(spawn).not.toHaveBeenCalled()

  probeCapability.mockResolvedValueOnce({ status: 'unsupported-wrapper' })
  start()
  await signIn.antigravitySignInReleased()
  expect(signIn.readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error: 'Google sign-in for Antigravity failed. Start sign-in again.'
  })

  probeCapability.mockRejectedValueOnce(new Error('SECRET_TOKEN /private/path'))
  start()
  await signIn.antigravitySignInReleased()
  expect(signIn.readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error: 'Google sign-in for Antigravity failed. Start sign-in again.'
  })
  expect(vi.mocked(console.warn).mock.calls.flat().map(String).join()).not.toContain('SECRET_TOKEN')

  vi.mocked(console.warn).mockClear()
  probeCapability.mockResolvedValueOnce({
    status: 'unsupported-version',
    version: '1.5.14+ya29.SyntheticCredential123'
  })
  start(row)
  await signIn.antigravitySignInReleased()
  expect(signIn.readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error: 'Update agy to 1.5.16+ to sign in (found 1.5.14).'
  })
  expect(
    JSON.stringify([
      vi.mocked(console.warn).mock.calls,
      signIn.readAntigravityChatSignInStatus(owner)
    ])
  ).not.toContain('SyntheticCredential123')
})
