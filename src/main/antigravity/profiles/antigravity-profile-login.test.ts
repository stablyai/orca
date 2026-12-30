import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import * as signIn from '../chat/antigravity-chat-sign-in'
import { parseAntigravityNativeCredential as parse } from '../credentials/native-credential-codec'
import { publishPosixCredentialFile } from '../credentials/native-file-credential-publish'
import * as files from '../credentials/native-file-credentials'
import { reserveAntigravityProfile } from './antigravity-profile-paths'
import * as profileLogin from './antigravity-profile-login'
import type { StoredAntigravityAccount as Account } from '../accounts/native-account-store'

const { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } = fs
const { readAntigravityCredentialFile: readRaw } = files
const posixIt = it.skipIf(process.platform === 'win32')
type Spec = { args: string[]; env: Record<string, string> }
const spawn = vi.hoisted(() => vi.fn<(spec: Spec) => unknown>())
vi.mock('@orca/process-host', () => ({
  spawnProcess: spawn,
  runProcess: async () => ({
    code: 0,
    stdout: fail.version ? '' : 'agy 1.5.30',
    stderr: '',
    timedOut: false
  })
}))
const fail = vi.hoisted(() => ({ version: false, held: 0, save: 0, archive: 0, temp: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>()
  return {
    ...real,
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
      if (hitHeld) {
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
const folder = (row: Account) => join(profiles, row.id)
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
  Object.assign(fail, { version: false, held: 0, save: 0, archive: 0, temp: 0 })
  const cfg = join(external, 'config')
  await mkdir(join(external, cli), { recursive: true })
  await mkdir(join(cfg, 'skills', 'demo'), { recursive: true })
  await writeFile(join(external, cli, token), 'outside')
  await writeFile(join(cfg, 'skills', 'demo', 'SKILL.md'), 'instructions')
  await writeFile(join(cfg, 'hooks.json'), '{"user":{}}')
  await writeFile(join(cfg, 'config.json'), '{"gateway":{"url":"private"},"theme":"light"}')
  const settings = '{"auth":{"type":"custom"},"modelProvider":"other","model":"saved"}'
  await writeFile(join(external, cli, 'settings.json'), settings)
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
    accountId: account?.id,
    withVaultWrite: async (operation) =>
      operation({
        read: async () => ({ accounts: structuredClone(saved), selectedAccountId: null }),
        write: async (vault) => {
          if (fail.save) {
            throw new SyntaxError('SECRET_VALUE')
          }
          saved = vault.accounts
        }
      })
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
const withoutId = (access_token: string, id_token_email?: string) =>
  JSON.stringify({ access_token, id_token_email })

it('repairs only the requested duplicate and preserves both copies on rejection or cancellation', async () => {
  const original = withoutId('old', email)
  expect(await finish(await begin(), original)).toBe('signedIn')
  const first = saved[0]
  const second = { ...first, id: 'second' }
  saved.push(second)
  const fresh = withoutId('new', email.toUpperCase())
  expect(await finish(await begin(second), fresh)).toBe('signedIn')
  const replacement = withoutId('replacement', email)
  expect(await finish(await begin(saved[1]), replacement)).toBe('signedIn')
  const repaired = saved[1]
  expect(await finish(await begin(repaired), withoutId('wrong', 'other@example.org'))).toBe(
    'failed'
  )
  const pending = await begin(repaired)
  await writeFile(join(pending.dir, cli, token), withoutId('cancelled', email))
  const cancel = signIn.cancelAntigravityChatSignIn(owner, pending.flowId)
  await pending.stopped
  pending.child.emit('close', null, 'SIGKILL')
  await cancel
  expect(await finish(await begin(), withoutId('ambiguous', email))).toBe('signedIn')
  expect(saved).toHaveLength(3)
  expect(saved[0]).toEqual(first)
  expect(saved[1].id).toBe(second.id)
  expect(saved[1].credentials).toBe(replacement)
  expect(await read(folder(first), cli, token)).toBe(original)
  expect(await read(folder(second), cli, token)).toBe(replacement)
})

it('keeps unnamed logins separate when signing in again', async () => {
  expect(await finish(await begin(), withoutId('first'))).toBe('signedIn')
  expect(await finish(await begin(saved[0]), withoutId('next'))).toBe('signedIn')
  expect(saved.map((row) => row.credentials)).toEqual([withoutId('first'), withoutId('next')])
  expect(await read(folder(saved[0]), cli, token)).toBe(withoutId('first'))
})

it('repairs a signed-out or damaged folder without replacing its other files', async () => {
  const row = await add()
  const app = join(folder(row), cli)
  await writeFile(join(app, 'keep'), 'settings')
  for (const previous of [null, '{']) {
    const path = join(app, token)
    await (previous === null ? rm(path) : writeFile(path, previous))
    const next = withoutId(previous === null ? 'restored' : 'repaired', email)
    expect(await finish(await begin(row), next)).toBe('signedIn')
    expect(saved[0].credentials).toBe(next)
    expect(await read(path)).toBe(next)
    expect(await read(app, 'keep')).toBe('settings')
  }
})

it('switches slots for Add and repair when the saved folder differs from the vault', async () => {
  const row = await add()
  const app = join(folder(row), cli)
  const marker = `${token}-unified-session`
  const unified = JSON.stringify({
    unified: true,
    token: { access_token: 'new', id_token_email: email }
  })
  const flow = await begin()
  await writeFile(join(flow.dir, cli, marker), '')
  await writeFile(join(flow.dir, cli, `${token}-unified`), unified)
  flow.child.emit('close', 0, null)
  await signIn.antigravitySignInReleased()
  expect(phase()).toBe('signedIn')
  expect(saved).toHaveLength(1)
  expect(saved[0].credentials).toBe(unified)
  expect(await read(app, `${token}-unified`)).toBe(unified)
  expect(await read(app, marker)).toBe('')
  saved[0].credentials = oldGrant()
  expect(await finish(await begin(row))).toBe('signedIn')
  expect(await readdir(app)).not.toContain(marker)
  expect(await read(app, token)).toBe(credential())
  expect(saved[0].credentials).toBe(credential())
})

it('accepts a renewal during repair and rechecks the requested row', async () => {
  const row = await add()
  const flow = await begin(row)
  saved[0] = { ...row, credentials: withoutId('renewed', email) }
  expect(await finish(flow)).toBe('signedIn')
  expect(saved[0].credentials).toBe(credential())
  expect(await read(folder(row), cli, token)).toBe(credential())
  const removed = await begin(row)
  saved = []
  expect(await finish(removed)).toBe('failed')
  expect(saved).toEqual([])
})

it('does not accept an unverified identity email as a repair match', async () => {
  const row = await add()
  saved[0].subject = null
  const claims = Buffer.from(
    JSON.stringify({ iss: 'accounts.google.com', sub: 'another', email, email_verified: false })
  ).toString('base64url')
  const other = JSON.stringify({
    access_token: 'other',
    id_token: `h.${claims}.s`,
    id_token_email: email
  })
  expect(await finish(await begin(row), other)).toBe('failed')
  expect(await read(folder(row), cli, token)).toBe(oldGrant())
})

it('keeps an Add in staging until the vault has saved its row', async () => {
  const options = profile()
  let folders: string[] = []
  options.withVaultWrite = async (op) =>
    op({
      read: async () => ({ accounts: [], selectedAccountId: null }),
      write: async () => {
        folders = await readdir(profiles)
      }
    })
  await direct(options, async (dir) => {
    await writeFile(join(dir, cli, token), oldGrant())
    return null
  })
  expect(folders.filter((name) => !name.startsWith('.') && !name.endsWith('.lock'))).toEqual([])
})

it('reclaims a crashed sign-in and leaves a live reservation alone', async () => {
  const active = await reserveAntigravityProfile(userDataDir, home)
  const abandoned = await reserveAntigravityProfile(userDataDir, home)
  const stale = abandoned.retired.replace('.discard-', '.pid-2147483647-')
  await writeFile(join(abandoned.dir, cli, token), oldGrant())
  await rename(abandoned.dir, stale)
  await add()
  await expect(stat(stale)).rejects.toMatchObject({ code: 'ENOENT' })
  await active.assertReserved()
})

it('distinguishes an unreadable version from an outdated install', async () => {
  fail.version = true
  const result = await direct(profile(), async () => null)
  expect(result?.error).toMatch(/could not read/i)
})

it.each(['failure', 'missing', 'subject', 'email', 'success'])(
  'reauth %s preserves private state and commits only a matching login',
  async (outcome) => {
    const row = await add()
    const app = join(folder(row), cli)
    await writeFile(join(app, 'settings.json'), 'local edit')
    await writeFile(join(app, 'installation_id'), installation)
    const { dir, child } = await begin(row)
    expect(dir).not.toBe(folder(row))
    expect(await read(dir, cli, 'installation_id')).toBe(installation)
    if (outcome !== 'missing') {
      const sub = outcome === 'subject' ? 'other' : 'one'
      const next =
        outcome === 'email'
          ? JSON.stringify({ access_token: 'new', id_token_email: 'other@example.org' })
          : credential(sub)
      await writeFile(join(dir, cli, token), next)
    }
    child.emit('close', outcome === 'failure' ? 1 : 0, null)
    await signIn.antigravitySignInReleased()
    expect(phase()).toBe(outcome === 'success' ? 'signedIn' : 'failed')
    expect(await readdir(profiles)).toEqual([row.id])
    expect(await read(app, 'settings.json')).toBe('local edit')
    const expected = outcome === 'success' ? credential() : oldGrant()
    expect(await read(app, token)).toBe(expected)
    expect(saved[0].credentials).toBe(expected)
  }
)
posixIt('refuses a symlink out of the skill snapshot', async () => {
  await symlink(join(external, cli, token), join(external, 'config', 'skills', 'demo', 'link'))
  snapshot = await externalState()
  start()
  await signIn.antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readdir(profiles)).toEqual([])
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
async function finish(flow: Awaited<ReturnType<typeof begin>>, contents = credential()) {
  await writeFile(join(flow.dir, cli, token), contents)
  flow.child.emit('close', 0, null)
  await signIn.antigravitySignInReleased()
  return phase()
}
posixIt('recovers a displaced grant and tolerates held cleanup failure', async () => {
  const row = await add()
  const app = join(folder(row), cli)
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
  displaced = await fs.open(join(folder(row), cli, token), 'r+')
  try {
    fail.archive = 1
    expect(await finish(await begin(row))).toBe('failed')
    expect(await read(folder(row), cli, token)).toBe(credential())
  } finally {
    await displaced.close()
  }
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
it('rejects a staged grant replaced before commit', async () => {
  const row = await add()
  let staged = ''
  const options = profile(row)
  const commit = options.withVaultWrite
  options.withVaultWrite = async (operation) => {
    if (staged) {
      await writeFile(staged, credential('other'))
    }
    return commit(operation)
  }
  const login = async (dir: string) => {
    staged = join(dir, cli, token)
    await writeFile(staged, credential())
    return null
  }
  await expect(direct(options, login)).rejects.toThrow('login changed')
  expect(await read(folder(row), cli, token)).toBe(oldGrant())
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
  const path = join(folder(row), cli, token)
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
