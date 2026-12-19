import type * as FsPromises from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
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
  runProfileLogin,
  type ProfileLogin,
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

const failures = vi.hoisted(() => ({ discard: false, held: false, save: false }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    rm: async (path: string, options: Parameters<typeof fs.rm>[1]) => {
      if (
        (failures.held && path.endsWith('.held')) ||
        (failures.discard && path.includes('.discard-'))
      ) {
        throw new Error('locked')
      }
      return fs.rm(path, options)
    }
  }
})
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
  Object.assign(failures, { discard: false, held: false, save: false })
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

function profile(account?: ManagedAntigravityAccount): ProfileLogin {
  return {
    userDataDir,
    account,
    read: async (id) => saved.findLast((row) => row.id === id),
    verifyIdentity: async (access) => ({
      issuer: 'https://accounts.google.com',
      subject: access === 'second' ? 'two' : 'one',
      email: 'one@example.org'
    }),
    save: async (row) => {
      if (failures.save) {
        throw new SyntaxError('SECRET_VALUE')
      }
      saved.push(row)
    }
  }
}

function start(account?: ManagedAntigravityAccount) {
  return startAntigravityChatSignIn(
    {
      profile: profile(account),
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
      profileDir: expect.any(String),
      email: 'one@example.org',
      subject: 'one',
      needsReauth: false
    }
  ])
  expect(saved[0].profileDir).toBe(join(profiles, saved[0].id))
  expect(dir).not.toBe(saved[0].profileDir)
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
  saved.push(row)
  await mkdir(profiles, { recursive: true, mode: 0o700 })
  await mkdir(row.profileDir, { mode: 0o700 })
  await writeFile(join(row.profileDir, 'keep'), 'existing')
  start(row)
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readFile(join(row.profileDir, 'keep'), 'utf8')).toBe('existing')
  expect(saved).toEqual([row])
})

it.skipIf(process.platform === 'win32')('refuses a symlink out of the skill snapshot', async () => {
  await symlink(join(external, cli, token), join(external, 'config', 'skills', 'demo', 'link'))
  snapshot = await externalState()
  start()
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readdir(profiles)).toEqual([])
})

it('retries a disconnected login after a crash without cleanup by the previous owner', async () => {
  const row = disconnectedAntigravityAccount(userDataDir, {
    id: 'retry',
    email: 'one@example.org',
    subject: 'one'
  })
  saved.push(row)
  const started = Promise.withResolvers<string>()
  const launch = { command: 'agy', env: { HOME: home, USERPROFILE: home } }
  void runProfileLogin(
    profile(row),
    launch,
    new AbortController().signal,
    async (_command, _env, dir) => {
      await writeFile(join(dir, cli, token), credential())
      started.resolve(dir)
      return new Promise(() => {})
    },
    () => {}
  )
  const abandoned = await started.promise
  expect(await readdir(profiles)).not.toContain(row.id)
  vi.resetModules()
  const restarted = await import('./antigravity-profile-login')
  const promoted = Promise.withResolvers<void>()
  void restarted.runProfileLogin(
    {
      ...profile(row),
      save: async () => {
        promoted.resolve()
        return new Promise(() => {})
      }
    },
    launch,
    new AbortController().signal,
    async (_command, _env, dir) => {
      expect(dir).not.toBe(abandoned)
      await writeFile(join(dir, cli, token), credential())
      return null
    },
    () => {}
  )
  await promoted.promise
  vi.resetModules()
  expect(await readFile(join(row.profileDir, cli, token), 'utf8')).toBe(credential())
  expect(await readdir(abandoned)).toContain(cli)
  const marker = join(row.profileDir, '.orca-pending-commit.json')
  expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual({ accountId: row.id })
  await writeFile(marker, JSON.stringify({ accountId: 'wrong' }))
  start(row)
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  await writeFile(marker, JSON.stringify({ accountId: row.id }))
  expect(await finish(await begin(row))).toBe('signedIn')
  expect(await readdir(row.profileDir)).not.toContain('.orca-pending-commit.json')
  expect(saved.at(-1)?.needsReauth).toBe(false)
})

async function finish(flow: Awaited<ReturnType<typeof begin>>, contents = credential()) {
  await writeFile(join(flow.dir, cli, token), contents)
  flow.child.emit('close', 0, null)
  await antigravitySignInReleased()
  return phase()
}

it.each(['token', 'marker', 'removal', 'revision'])(
  'rejects stale reauth after %s changes',
  async (change) => {
    const row = await add()
    const path = join(row.profileDir, cli, token)
    const pending = await begin(row)
    if (change === 'token') {
      await writeFile(path, credential('one', 'one@example.org', 'newer'))
    }
    if (change === 'marker') {
      await writeFile(`${path}-unified-session`, '')
    }
    if (change === 'revision') {
      saved[0] = { ...row, updatedAt: 10 }
    }
    if (change === 'removal') {
      saved = []
    }
    const before = await readFile(path, 'utf8')
    expect(await finish(pending)).toBe('failed')
    expect(await readFile(path, 'utf8')).toBe(before)
    expect(saved.length).toBe(change === 'removal' ? 0 : 1)
  }
)

it('learns a verified subject once and refuses a shared email with another subject', async () => {
  const label = JSON.stringify({ access_token: 'old', id_token_email: 'one@example.org' })
  expect(await finish(await begin(), label)).toBe('failed')
  const row = await add()
  saved[0] = { ...row, subject: null }
  const path = join(row.profileDir, cli, token)
  await writeFile(path, label)
  failures.save = true
  expect(await finish(await begin(saved[0]))).toBe('failed')
  expect(await readFile(path, 'utf8')).toBe(label)
  expect(
    JSON.stringify([vi.mocked(console.warn).mock.calls, readAntigravityChatSignInStatus(owner)])
  ).not.toContain('SECRET_VALUE')
  failures.save = false
  expect(await finish(await begin(saved[0]), label)).toBe('failed')
  expect(await finish(await begin(saved[0]))).toBe('signedIn')
  expect(saved[1].subject).toBe('one')
  expect(await finish(await begin(saved[1]), credential('two', 'one@example.org', 'second'))).toBe(
    'failed'
  )
  expect(await readFile(join(saved[0].profileDir, cli, token), 'utf8')).toBe(credential())
})

it.each(['"ACCESS_TOKEN":"other"', '"refresh_token":"a","Refresh_Token":"b"'])(
  'rejects ambiguous grants with %s',
  async (fields) => {
    expect(await finish(await begin(), credential().replace('{', `{${fields},`))).toBe('failed')
    expect(saved).toEqual([])
  }
)

it.skipIf(process.platform === 'win32')(
  'recovers a displaced grant and tolerates held cleanup failure',
  async () => {
    const row = await add()
    const app = join(row.profileDir, cli)
    const stage = join(app, '.orca-credential-switch')
    await mkdir(stage, { mode: 0o700 })
    const prefix = join(stage, `${token}.0123456789abcdef`)
    await writeFile(`${prefix}.tmp`, credential(), { mode: 0o600 })
    await rename(join(app, token), `${prefix}.held`)
    const pending = await begin(row)
    failures.held = true
    expect(await finish(pending)).toBe('signedIn')
    expect(await readFile(join(app, token), 'utf8')).toBe(credential())
    expect((await readdir(stage)).some((name) => name.endsWith('.held'))).toBe(true)
  }
)

it('preserves committed success if cleanup fails', async () => {
  const row = await add()
  failures.discard = true
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(await finish(await begin(row))).toBe('signedIn')
  }
  expect(await readdir(profiles)).toHaveLength(4)
  expect(await readFile(join(row.profileDir, cli, token), 'utf8')).toBe(credential())
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('staging directory'))
  const unrelated = '.login-abcdef.discard-1-2-3'
  await mkdir(join(profiles, unrelated), { mode: 0o700 })
  failures.discard = false
  expect(await finish(await begin(row))).toBe('signedIn')
  expect((await readdir(profiles)).sort()).toEqual([unrelated, row.id].sort())
})

it('keeps secrets out of config and skill snapshots', async () => {
  const config = join(external, 'config')
  await writeFile(
    join(config, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        demo: {
          command: 'demo',
          args: ['Bearer secret'],
          url: 'https://user:pass@example.org',
          env: { KEY: 'secret' },
          headers: { Authorization: 'secret' },
          httpHeaders: { Authorization: 'secret' }
        }
      }
    })
  )
  await writeFile(
    join(config, 'config.json'),
    '{"client_secret":"secret","nested":{"password":"secret","auth-token":"secret"}}'
  )
  for (const name of ['.env.local', 'secret.key', 'service-account.json', 'keyring.json']) {
    await writeFile(join(config, 'skills', 'demo', name), '{"private_key":"private"}')
  }
  snapshot = await externalState()
  const pending = await begin()
  const dest = join(pending.dir, 'config')
  expect(JSON.parse(await readFile(join(dest, 'mcp_config.json'), 'utf8'))).toEqual({
    mcpServers: { demo: { command: 'demo' } }
  })
  expect(JSON.parse(await readFile(join(dest, 'config.json'), 'utf8'))).toEqual({ nested: {} })
  expect(await readdir(join(dest, 'skills', 'demo'))).toEqual(['SKILL.md'])
  await finish(pending)
})

it.each(['credential', 'configuration'])(
  'sanitizes malformed %s before logging or publishing',
  async (kind) => {
    const invalid = '{"x":SECRET_VALUE}'
    if (kind === 'configuration') {
      await writeFile(join(external, cli, 'settings.json'), invalid)
      snapshot = await externalState()
      start()
      await antigravitySignInReleased()
    } else {
      await finish(await begin(), invalid)
    }
    expect(readAntigravityChatSignInStatus(owner).flow?.error).toBe(
      'Google sign-in for Antigravity failed. Start sign-in again.'
    )
    expect(vi.mocked(console.warn).mock.calls.flat().map(String).join()).not.toContain(
      'SECRET_VALUE'
    )
  }
)

it('does not release a different target or a child that failed to terminate', async () => {
  const row = await add()
  const pending = await begin(row)
  expect(() => start()).toThrow('in progress')
  const cancelled = cancelAntigravityChatSignIn(owner, pending.flowId)
  await pending.stopped
  pending.child.emit('error', new Error('kill failed'))
  expect(await readdir(pending.dir)).toContain(cli)
  pending.child.emit('close', null, 'SIGKILL')
  await cancelled
  expect(await readdir(profiles)).toEqual([row.id])
})

it('rejects a staged grant replaced during identity verification', async () => {
  const row = await add()
  let staged = ''
  await expect(
    runProfileLogin(
      {
        ...profile(row),
        verifyIdentity: async () => {
          await writeFile(staged, credential('other'))
          return { issuer: 'https://accounts.google.com', subject: 'one', email: 'one@example.org' }
        }
      },
      { command: 'agy', env: { HOME: home, USERPROFILE: home } },
      new AbortController().signal,
      async (_command, _env, dir) => {
        staged = join(dir, cli, token)
        await writeFile(staged, credential())
        return null
      },
      () => {}
    )
  ).rejects.toThrow('login changed')
  expect(await readFile(join(row.profileDir, cli, token), 'utf8')).toBe(
    credential('one', 'one@example.org', 'old')
  )
})

it('leaves a replacement directory untouched after losing the reservation', async () => {
  const pending = await begin()
  await rename(pending.dir, join(home, 'moved'))
  await mkdir(pending.dir, { mode: 0o700 })
  await writeFile(join(pending.dir, 'keep'), 'existing')
  pending.child.emit('close', 0, null)
  await antigravitySignInReleased()
  expect(phase()).toBe('failed')
  expect(await readFile(join(pending.dir, 'keep'), 'utf8')).toBe('existing')
})
