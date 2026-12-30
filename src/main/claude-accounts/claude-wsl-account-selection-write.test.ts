import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ClaudeManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { noteLocalWslTerminalSpawn } from '../ipc/pty/spawn/spawn-wsl-distro-notes'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { listRunningWslDistrosAsync } from '../wsl/discovery/distro-catalog'
import { noteWslDistroMayHaveStopped } from '../wsl/discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import type { WslSpec } from '../wsl/execution/wsl-runner'
import { pushWslOrcadHostAccountEnv } from '../wsl/orcad/wsl-orcad-host-account-push'
import { ClaudeAccountService } from './service'
import { ClaudeRuntimeAuthService } from './runtime-auth-service'

/** `running` null: `wsl --list --running` fails. */
const wsl = vi.hoisted(
  (): { running: string[] | null; distro: string; home: string; run: Mock; helper: Mock } => ({
    running: [],
    distro: '',
    home: '',
    run: vi.fn(),
    helper: vi.fn()
  })
)
/** The share's paths, read from the made-up distro's folder. */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const share = () => `\\\\wsl.localhost\\${wsl.distro}`
  return {
    ...actual,
    lstat: (path: string) =>
      actual.lstat(
        path.startsWith(share()) ? path.slice(share().length).replaceAll('\\', '/') : path
      )
  }
})
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHomeAsync: async () => `\\\\wsl.localhost\\${wsl.distro}${wsl.home.replaceAll('/', '\\')}`,
  listRunningWslDistrosAsync: (options: object) =>
    resolveRunningWslDistros(async () => {
      if (!wsl.running) {
        throw new Error('made-up list failure')
      }
      return wsl.running
    }, options)
}))
vi.mock('../wsl/execution/wsl-runner', () => ({ runWslProcess: wsl.run }))
vi.mock('../wsl/execution/wsl-guest-node-helper', () => ({
  runWslGuestNodeHelper: wsl.helper
}))

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.invalid`,
  managedAuthPath: '',
  managedAuthRuntime: 'wsl',
  wslDistro: wsl.distro,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const target = () => ({ runtime: 'wsl' as const, wslDistro: wsl.distro })
const platform = process.platform
let selected: string
let distros = 0
let service: ClaudeRuntimeAuthService

const profilesDir = () => join(wsl.home, '.local/share/orca/claude-profiles')
const pointer = () => {
  const file = join(profilesDir(), 'selected-wsl-made-up-data')
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}
const homeOf = (id: string) => join(profilesDir(), id, 'home')
const select = (id: string) => {
  selected = id
  return service.syncForCurrentSelection(target())
}

const startService = () =>
  new ClaudeRuntimeAuthService({
    updateSettings: vi.fn(),
    getSettings: () => ({
      ...getDefaultSettings(wsl.home),
      claudeManagedAccounts: [account('a'), account('b')],
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { [wsl.distro]: selected } }
    })
  })
/** As Orca notes it, before any list names the distro that the terminal is starting. */
const openTerminal = (spawnStartedAt = performance.now()) =>
  noteLocalWslTerminalSpawn({
    ptyId: 'made-up-pty',
    wslDistro: wsl.distro,
    reattach: false,
    spawnStartedAt,
    connectionId: null,
    shellOverride: 'wsl.exe',
    cwd: undefined
  })

/** Runs the guest script for real; it gets its input once `stdin` resolves. */
function runInGuest(spec: WslSpec, stdin?: Promise<void>) {
  const { promise, resolve } = Promise.withResolvers<object>()
  const child = spawn('sh', ['-c', spec.script ?? '', 'sh', ...(spec.args ?? [])])
  let stdout = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('close', (code) => resolve({ code, stdout, stderr, timedOut: false }))
  void Promise.resolve(stdin).then(() => child.stdin.end(spec.input ?? ''))
  return promise
}

describe.skipIf(platform === 'win32')('a Claude account selected for a WSL distro', () => {
  beforeEach(async () => {
    // A name and a time of its own: a stop or a failed list in one test must not hold up the next.
    wsl.distro = `made-up-${++distros}`
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + distros * 1_200_000 })
    wsl.home = mkdtempSync(join(tmpdir(), 'orca-made-up-distro-'))
    wsl.running = [wsl.distro]
    wsl.run.mockReset().mockImplementation((spec: WslSpec) => runInGuest(spec))
    wsl.helper.mockReset().mockResolvedValue('')
    installFakeAppEnvironment({ getPath: () => join(wsl.home, 'made-up-data') })
    selected = 'a'
    Object.defineProperty(process, 'platform', { value: 'win32' })
    service = startService()
    await service.publishAll()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', { value: platform })
    rmSync(wsl.home, { recursive: true, force: true })
  })

  it.each([
    ['is stopped', []],
    ['can not be listed', null]
  ])('is written once the distro runs, not while it %s, and only the last one', async (_, list) => {
    wsl.run.mockClear()
    wsl.running = list
    await select('b')
    await select('a')
    await select('b')
    expect(wsl.run).not.toHaveBeenCalled()

    // Any later list that names it, past the wait after a failed one.
    vi.setSystemTime(Date.now() + 600_000)
    wsl.running = [wsl.distro]
    await listRunningWslDistrosAsync()
    await vi.waitFor(() => expect(pointer()).toBe(homeOf('b')), 10_000)
  })

  it.each([
    ['setting up its folder', false],
    ["checking its folder's address", true]
  ])('stops %s once the distro stops', async (_, isAddressCheck) => {
    if (isAddressCheck) {
      mkdirSync(homeOf('b'), { recursive: true })
      writeFileSync(join(profilesDir(), 'b', 'profile.json'), '{}')
    }
    const nextStep = Promise.withResolvers<void>()
    const steps = vi.fn(async (requireRunning?: () => Promise<void>) => {
      await nextStep.promise
      await requireRunning?.()
      return ''
    })
    wsl.helper.mockImplementation(async ({ helperArgs, requireRunning }) =>
      helperArgs.at(-1) === 'b' && helperArgs.includes('check:address') === isAddressCheck
        ? steps(requireRunning)
        : ''
    )
    await select('b')
    await vi.waitFor(() => expect(steps).toHaveBeenCalled(), 10_000)
    wsl.running = []
    nextStep.resolve()
    await vi.waitFor(() => expect(steps.mock.settledResults[0]?.type).toBe('rejected'), 10_000)
  })

  it('reaches its host once the distro runs again, and never starts it', async () => {
    const nextStep = Promise.withResolvers<void>()
    const setUpWhile = vi.fn()
    wsl.helper.mockImplementation(async ({ helperArgs, requireRunning }) => {
      if (helperArgs.at(-1) === 'b') {
        await nextStep.promise
        await requireRunning?.()
        setUpWhile(wsl.running)
      }
      return ''
    })
    const call = vi.fn(async (_method: string, _params: unknown) => {
      return { id: 'made-up', ok: true as const, result: null, _meta: { runtimeId: 'made-up' } }
    })
    selected = 'b'
    const pushing = pushWslOrcadHostAccountEnv(
      { environmentId: 'made-up', distro: wsl.distro, hostSupports: async () => 'supported', call },
      {
        prepareClaudeLaunch: (to, purpose) => service.prepareForClaudeLaunch(to, { purpose }),
        claudeTerminalEnv: () => ({}),
        prepareCodexHome: async () => null,
        managedAccountSelected: () => true,
        accountNotApplied: () => {}
      }
    )
    // Not the last call: account a's own check can still come in behind it.
    await vi.waitFor(
      () => expect(wsl.helper.mock.calls.map(([spec]) => spec.helperArgs.at(-1))).toContain('b'),
      10_000
    )
    wsl.running = []
    nextStep.resolve()
    await pushing
    expect(setUpWhile).not.toHaveBeenCalled()

    wsl.running = [wsl.distro]
    openTerminal()
    await vi.waitFor(() => expect(call).toHaveBeenCalled(), 10_000)
    expect(call.mock.calls[0]?.[1]).toMatchObject({ claude: { CLAUDE_CONFIG_DIR: homeOf('b') } })
  })

  it('is written as a terminal starts the distro', async () => {
    wsl.running = []
    await select('b')
    expect(pointer()).toBe(homeOf('a'))
    openTerminal()
    await vi.waitFor(() => expect(pointer()).toBe(homeOf('b')), 10_000)
  })

  it('is not written into a distro stopped while its terminal was starting', async () => {
    wsl.running = []
    await select('b')
    wsl.run.mockClear()
    const spawnStartedAt = performance.now()
    noteWslDistroMayHaveStopped(wsl.distro, { seen: true })
    openTerminal(spawnStartedAt)
    await listRunningWslDistrosAsync()
    await vi.dynamicImportSettled()
    expect(wsl.run).not.toHaveBeenCalled()

    // Another start, or a wrong stop note: a list that names it again releases the write.
    wsl.running = [wsl.distro]
    openTerminal(spawnStartedAt)
    await vi.waitFor(() => expect(pointer()).toBe(homeOf('b')), 10_000)
  })

  it.each([
    ['is stopped', []],
    ['can not be listed', null]
  ])('outlives an Orca restart while the distro %s', async (_, list) => {
    wsl.run.mockClear()
    // Saved, then Orca quit: its waiting write is gone.
    selected = 'b'
    wsl.running = list
    await startService().publishAll()
    expect(wsl.run).not.toHaveBeenCalled()
    openTerminal()
    await vi.waitFor(() => expect(pointer()).toBe(homeOf('b')), 10_000)
  })

  it('is written before a removed account loses its folder in a stopped distro', async () => {
    wsl.running = []
    await select('b')
    expect(pointer()).toBe(homeOf('a'))
    const login = join(homeOf('a'), '.credentials.json')
    mkdirSync(homeOf('a'), { recursive: true })
    writeFileSync(login, 'login')
    let followed: string | null = null
    wsl.run.mockImplementation((spec: WslSpec) => {
      if (existsSync(login)) {
        followed = pointer()
      }
      return runInGuest(spec)
    })
    await service.removeAccountFolder('a', target())
    expect(existsSync(login)).toBe(false)
    expect(followed).toBe(homeOf('b'))
  })

  function removalService() {
    const settings = getDefaultSettings(wsl.home)
    settings.claudeManagedAccounts = [account('a'), account('b')]
    return new ClaudeAccountService(
      {
        getSettings: () => settings,
        updateSettings: (patch) => Object.assign(settings, patch),
        updateSettingsAndFlush: async (patch, options) =>
          Object.assign(settings, patch, options?.deriveUpdates?.(settings))
      },
      {
        evictInactiveClaudeCache: vi.fn(),
        refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
      },
      service
    )
  }

  it('drops the account when a running Claude recreates private files after deletion', async () => {
    await select('b')
    const home = homeOf('a')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, '.credentials.json'), 'login')
    symlinkSync(homeOf('b'), join(home, 'projects'))
    // Recreate the files after each deletion, without depending on process scheduling.
    wsl.run.mockImplementation((spec: WslSpec) => {
      if (!spec.script || spec.args?.[0] !== join(profilesDir(), 'a')) {
        return runInGuest(spec)
      }
      return runInGuest({
        ...spec,
        script: `writer_home="$1/home"
rm() { command rm "$@"; mkdir -p "$writer_home/debug"; echo '{}' > "$writer_home/.claude.json"; }
${spec.script}`
      })
    })
    const result = await removalService().removeAccount('a')
    expect(result.accounts.map(({ id }) => id)).toEqual(['b'])
    expect(readdirSync(home).sort()).toEqual(['.claude.json', 'debug', 'projects'])
  })

  it.skipIf(process.getuid?.() === 0).each(['home', '.reauth-pending'])(
    'keeps the account for retry when the login in %s cannot be deleted',
    async (name) => {
      await select('b')
      const dir = join(profilesDir(), 'a', name)
      mkdirSync(dir, { recursive: true })
      const login = join(dir, '.credentials.json')
      writeFileSync(login, 'login')
      const accounts = removalService()
      chmodSync(dir, 0o500)
      try {
        await expect(accounts.removeAccount('a')).rejects.toThrow('delete')
        expect(existsSync(login)).toBe(true)
        expect(accounts.listAccounts().accounts.map(({ id }) => id)).toEqual(['a', 'b'])
      } finally {
        chmodSync(dir, 0o700)
      }
      await accounts.removeAccount('a')
      expect(existsSync(login)).toBe(false)
    }
  )

  it('drops the account when the distro no longer starts despite a cached home', async () => {
    await select('b')
    wsl.run.mockResolvedValue({
      code: -1,
      stdout: 'WSL_E_DISTRO_NOT_FOUND',
      stderr: '',
      timedOut: false
    })
    const result = await removalService().removeAccount('a')
    expect(result.accounts.map(({ id }) => id)).toEqual(['b'])
  })

  it('reaches the distro although its host is given the account at the same moment', async () => {
    const hostWrote = Promise.withResolvers<void>()
    wsl.run.mockImplementationOnce((spec: WslSpec) => runInGuest(spec, hostWrote.promise))
    const warn = vi.spyOn(console, 'warn')
    const selecting = select('b')
    await vi.waitFor(
      () =>
        expect(readdirSync(profilesDir()).filter((name) => name.endsWith('.tmp'))).toHaveLength(1),
      10_000
    )
    await service.prepareForClaudeLaunch(target(), { purpose: 'push' })
    hostWrote.resolve()
    await selecting
    expect(warn).not.toHaveBeenCalled()
    expect(pointer()).toBe(homeOf('b'))
  })
})
