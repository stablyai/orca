import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import {
  antigravitySignInReleased,
  cancelAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
} from '../antigravity-chat-sign-in'
import {
  disconnectedAntigravityAccount,
  type ManagedAntigravityAccount
} from './antigravity-profile-login'

type Spec = { args: string[]; env: Record<string, string> }
const spawn = vi.hoisted(() => vi.fn<(spec: Spec) => unknown>())
vi.mock('@orca/process-host', () => ({ spawnProcess: spawn }))
vi.mock('./agy-isolation-capability', () => ({
  probeAgyIsolationCapability: async () => ({
    status: 'supported',
    binaryPath: 'agy',
    supportsUnified: true
  })
}))

let home: string, external: string, userDataDir: string, profiles: string
let snapshot: string[]
let saved: ManagedAntigravityAccount[]
const cli = 'antigravity-cli'
const token = 'antigravity-oauth-token'
const installation = '12345678-1234-4567-89ab-123456789012'
const owner = 'client'
const phase = () => readAntigravityChatSignInStatus(owner).flow?.phase
const credential = (sub = 'one', email = 'one@example.org', access = 'new') => {
  const claims = Buffer.from(
    JSON.stringify({ iss: 'accounts.google.com', sub, email, email_verified: true })
  ).toString('base64url')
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
  await mkdir(join(external, cli), { recursive: true })
  await mkdir(join(external, 'config', 'skills', 'demo'), { recursive: true })
  await writeFile(join(external, cli, token), 'outside')
  await writeFile(join(external, 'config', 'skills', 'demo', 'SKILL.md'), 'instructions')
  await writeFile(join(external, 'config', 'hooks.json'), '{"user":{}}')
  await writeFile(
    join(external, 'config', 'config.json'),
    '{"gateway":{"url":"private"},"theme":"light"}'
  )
  await writeFile(
    join(external, cli, 'settings.json'),
    '{"auth":{"type":"custom"},"modelProvider":"other","model":"saved"}'
  )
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

function start(account?: ManagedAntigravityAccount) {
  return startAntigravityChatSignIn(
    {
      profile: {
        userDataDir,
        account,
        save: async (row) => {
          saved.push(row)
        }
      },
      agy: async () => ({
        command: 'agy',
        env: {
          HOME: home,
          USERPROFILE: home,
          GEMINI_HOME: external,
          AGY_ADC_AUTH: '1',
          GEMINI_API_KEY: 'private',
          GOOGLE_APPLICATION_CREDENTIALS: 'private',
          HTTPS_PROXY: 'proxy',
          SSL_CERT_FILE: 'ca'
        }
      }),
      signedIn: () => {}
    },
    owner
  )
}

async function begin(account?: ManagedAntigravityAccount) {
  const pending = nextChild()
  const { flowId } = start(account)
  const spec = await Promise.race([
    pending.started,
    antigravitySignInReleased()!.then(() => {
      throw new Error(JSON.stringify(readAntigravityChatSignInStatus(owner)))
    })
  ])
  return { ...pending, flowId, ...spec, dir: spec.env.GEMINI_HOME }
}

async function add() {
  const { dir, child } = await begin()
  await writeFile(join(dir, cli, token), credential('one', 'one@example.org', 'old'))
  child.emit('close', 0, null)
  await antigravitySignInReleased()
  expect(phase()).toBe('signedIn')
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
  expect(await readFile(join(dir, cli, 'installation_id'), 'utf8')).toBe(installation)
  expect(await readFile(join(dir, 'config', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(
    'instructions'
  )
  expect(await readFile(join(dir, 'config', 'hooks.json'), 'utf8')).toBe('{"user":{}}')
  expect(JSON.parse(await readFile(join(dir, 'config', 'config.json'), 'utf8'))).toEqual({
    theme: 'light'
  })
  expect(JSON.parse(await readFile(join(dir, cli, 'settings.json'), 'utf8'))).toEqual({
    model: 'saved'
  })
  const fallback = nextChild()
  child.stderr.write('unknown command "login"\n')
  child.emit('close', 1, null)
  expect((await fallback.started).args).toEqual([
    'acp',
    '--gemini-dir',
    dir,
    '--app-data-dir',
    cli,
    '--login'
  ])
  expect(saved).toEqual([])
  await writeFile(join(dir, cli, `${token}-unified-session`), '')
  await writeFile(
    join(dir, cli, `${token}-unified`),
    JSON.stringify({ unified: true, token: JSON.parse(credential()) })
  )
  fallback.child.emit('close', 0, null)
  await antigravitySignInReleased()
  expect(saved).toEqual([
    {
      id: expect.any(String),
      profileDir: dir,
      email: 'one@example.org',
      subject: 'one',
      needsReauth: false
    }
  ])
  expect(dir).toBe(join(profiles, saved[0].id))
})

it.each([false, true])(
  'waits for child exit before discarding only staging on cancel (reauth %s)',
  async (reauth) => {
    const row = reauth ? await add() : undefined
    const { dir, flowId, child, stopped } = await begin(row)
    await writeFile(join(dir, cli, token), credential())
    const cancelled = cancelAntigravityChatSignIn(owner, flowId)
    await stopped
    expect(await readFile(join(dir, cli, token), 'utf8')).toBe(credential())
    child.emit('close', null, 'SIGTERM')
    await cancelled
    expect(phase()).toBe('cancelled')
    expect(await readdir(profiles)).toEqual(row ? [row.id] : [])
    expect(saved).toHaveLength(row ? 1 : 0)
    if (row) {
      expect(await readFile(join(row.profileDir, cli, token), 'utf8')).toBe(
        credential('one', 'one@example.org', 'old')
      )
    }
  }
)

it.each(['failure', 'missing', 'subject', 'email', 'success'])(
  'reauth %s preserves private state and commits only a matching login',
  async (outcome) => {
    const row = await add()
    const app = join(row.profileDir, cli)
    await writeFile(join(app, 'settings.json'), 'local edit')
    await writeFile(join(app, 'installation_id'), installation)
    const { dir, child } = await begin(row)
    expect(dir).not.toBe(row.profileDir)
    expect(await readFile(join(dir, cli, 'installation_id'), 'utf8')).toBe(installation)
    if (outcome !== 'missing') {
      await writeFile(
        join(dir, cli, token),
        credential(
          outcome === 'subject' ? 'other' : 'one',
          outcome === 'email' ? 'other@example.org' : 'one@example.org'
        )
      )
    }
    child.emit('close', outcome === 'failure' ? 1 : 0, null)
    await antigravitySignInReleased()
    expect(phase()).toBe(outcome === 'success' ? 'signedIn' : 'failed')
    expect(await readdir(profiles)).toEqual([row.id])
    expect(await readFile(join(app, 'settings.json'), 'utf8')).toBe('local edit')
    expect(await readFile(join(app, token), 'utf8')).toBe(
      credential('one', 'one@example.org', outcome === 'success' ? 'new' : 'old')
    )
  }
)

it('keeps vault-only rows disconnected and refuses an occupied target', async () => {
  const old = {
    id: 'legacy',
    displayName: 'Work',
    email: 'one@example.org',
    subject: 'one',
    credentials: 'vault secret'
  }
  const row = disconnectedAntigravityAccount(userDataDir, old)
  expect(row).toEqual({
    id: 'legacy',
    displayName: 'Work',
    email: 'one@example.org',
    subject: 'one',
    profileDir: join(profiles, 'legacy'),
    needsReauth: true
  })
  await mkdir(profiles, { recursive: true, mode: 0o700 })
  await mkdir(row.profileDir, { mode: 0o700 })
  await writeFile(join(row.profileDir, 'keep'), 'existing')
  start(row)
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readFile(join(row.profileDir, 'keep'), 'utf8')).toBe('existing')
  expect(saved).toEqual([])
})

it.skipIf(process.platform === 'win32')('refuses a symlink out of the skill snapshot', async () => {
  await symlink(join(external, cli, token), join(external, 'config', 'skills', 'demo', 'link'))
  snapshot = await externalState()
  start()
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readdir(profiles)).toEqual([])
})

it('a fresh service cannot resume or publish an interrupted sign-in', async () => {
  const { flowId, child } = await begin()
  vi.resetModules()
  const restarted = await import('../antigravity-chat-sign-in')
  expect(restarted.readAntigravityChatSignInStatus(owner).flow).toBeNull()
  expect(restarted.antigravitySignInReleased()).toBeNull()
  expect(saved).toEqual([])
  const cleanup = cancelAntigravityChatSignIn(owner, flowId)
  child.emit('close', null, 'SIGTERM')
  await cleanup
})
