import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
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
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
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
  (): {
    running: string[] | null
    distro: string
    home: string
    run: Mock
    helper: Mock
    track: Mock
  } => ({
    running: [],
    distro: '',
    home: '',
    run: vi.fn(),
    helper: vi.fn(),
    track: vi.fn()
  })
)
vi.mock('../telemetry/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  track: wsl.track
}))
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
    wsl.track.mockReset()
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
        prepareClaudeLaunch: (to, purpose) => service.prepareForClaudeLaunch(to, purpose),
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
    expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', { result: 'cleanup_failed' })
  })

  it('keeps private history, links and history merge leftovers in WSL with spaces while sparing link targets', async () => {
    await select('b')
    const home = homeOf('a')
    const sharedRoot = join(wsl.home, 'shared claude dir')
    const sharedTranscripts = join(sharedRoot, 'transcripts with spaces')
    mkdirSync(sharedTranscripts, { recursive: true })
    writeFileSync(join(sharedTranscripts, 'shared chat.jsonl'), 'shared\n')
    mkdirSync(join(home, 'projects'), { recursive: true })
    writeFileSync(join(home, 'projects', 'private chat.jsonl'), 'private-wsl\n')
    writeFileSync(join(home, 'history.jsonl'), 'prompt\n')
    writeFileSync(join(home, 'history.jsonl.orca-profile-merge'), 'pending\n')
    symlinkSync(sharedTranscripts, join(home, 'transcripts'))
    symlinkSync(join(sharedRoot, 'missing todos'), join(home, 'todos'))
    mkdirSync(join(home, 'transcripts.orca-profile-merge'), { recursive: true })
    writeFileSync(join(home, 'transcripts.orca-profile-merge', 'left over.jsonl'), 'leftover\n')
    mkdirSync(join(home, 'transcripts.1700000000000.orca-profile-merge'), { recursive: true })
    writeFileSync(
      join(home, 'transcripts.1700000000000.orca-profile-merge', 'dated.jsonl'),
      'dated\n'
    )
    mkdirSync(join(home, 'sessions'), { recursive: true })
    writeFileSync(join(home, 'sessions', 'live.json'), '{}')
    mkdirSync(join(home, 'plugins.orca-profile-merge'), { recursive: true })
    writeFileSync(join(home, 'plugins.orca-profile-merge', 'secret.json'), 'secret')
    writeFileSync(join(home, '.credentials.json'), 'login')
    writeFileSync(join(home, 'file with spaces.txt'), 'temp')

    const result = await removalService().removeAccount('a')
    expect(result.accounts.map(({ id }) => id)).toEqual(['b'])
    expect(existsSync(join(home, '.credentials.json'))).toBe(false)
    expect(existsSync(join(home, 'sessions'))).toBe(false)
    expect(existsSync(join(home, 'plugins.orca-profile-merge'))).toBe(false)
    expect(existsSync(join(home, 'file with spaces.txt'))).toBe(false)
    expect(readFileSync(join(home, 'projects', 'private chat.jsonl'), 'utf8')).toBe('private-wsl\n')
    expect(readFileSync(join(home, 'history.jsonl'), 'utf8')).toBe('prompt\n')
    expect(readFileSync(join(home, 'history.jsonl.orca-profile-merge'), 'utf8')).toBe('pending\n')
    expect(
      readFileSync(join(home, 'transcripts.orca-profile-merge', 'left over.jsonl'), 'utf8')
    ).toBe('leftover\n')
    expect(
      readFileSync(
        join(home, 'transcripts.1700000000000.orca-profile-merge', 'dated.jsonl'),
        'utf8'
      )
    ).toBe('dated\n')
    expect(lstatSync(join(home, 'transcripts')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(home, 'todos')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(sharedTranscripts, 'shared chat.jsonl'), 'utf8')).toBe('shared\n')
    expect(wsl.track).toHaveBeenCalledTimes(1)
    expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
      result: 'private_history_kept'
    })
  })

  it.skipIf(process.getuid?.() === 0)(
    'still keeps the WSL row when a login remains alongside kept private history',
    async () => {
      await select('b')
      const home = homeOf('a')
      mkdirSync(join(home, 'projects'), { recursive: true })
      writeFileSync(join(home, 'projects', 'chat.jsonl'), 'keep\n')
      writeFileSync(join(home, '.credentials.json'), 'login')
      const accounts = removalService()
      chmodSync(home, 0o500)
      try {
        await expect(accounts.removeAccount('a')).rejects.toThrow('delete')
        expect(accounts.listAccounts().accounts.map(({ id }) => id)).toEqual(['a', 'b'])
        expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
          result: 'cleanup_failed'
        })
      } finally {
        chmodSync(home, 0o700)
      }
      await accounts.removeAccount('a')
      expect(readFileSync(join(home, 'projects', 'chat.jsonl'), 'utf8')).toBe('keep\n')
    }
  )

  it('removes an unsaved WSL link-only folder completely, keeps real history, and keeps late folders', async () => {
    await select('b')
    const sharedTarget = join(wsl.home, 'shared target with spaces')
    mkdirSync(sharedTarget, { recursive: true })
    writeFileSync(join(sharedTarget, 'keep.jsonl'), 'shared\n')

    const linksOnly = homeOf('unsaved-links')
    mkdirSync(linksOnly, { recursive: true })
    writeFileSync(join(profilesDir(), 'unsaved-links', 'profile.json'), '{}')
    symlinkSync(sharedTarget, join(linksOnly, 'projects'))
    writeFileSync(join(linksOnly, '.credentials.json'), 'login')
    await service.removeAccountFolder('unsaved-links', target())
    expect(existsSync(join(profilesDir(), 'unsaved-links'))).toBe(false)
    expect(readFileSync(join(sharedTarget, 'keep.jsonl'), 'utf8')).toBe('shared\n')

    const withPrivate = homeOf('unsaved-private')
    mkdirSync(join(withPrivate, 'projects'), { recursive: true })
    writeFileSync(join(withPrivate, 'projects', 'private chat.jsonl'), 'unsaved-wsl\n')
    symlinkSync(sharedTarget, join(withPrivate, 'transcripts'))
    await service.removeAccountFolder('unsaved-private', target())
    expect(existsSync(join(withPrivate, 'transcripts'))).toBe(false)
    expect(readFileSync(join(withPrivate, 'projects', 'private chat.jsonl'), 'utf8')).toBe(
      'unsaved-wsl\n'
    )
    expect(readFileSync(join(sharedTarget, 'keep.jsonl'), 'utf8')).toBe('shared\n')

    // Linked account home itself must be unlinked without touching its target.
    mkdirSync(join(profilesDir(), 'unsaved-linked-home'), { recursive: true })
    symlinkSync(sharedTarget, homeOf('unsaved-linked-home'))
    await service.removeAccountFolder('unsaved-linked-home', target())
    expect(existsSync(join(profilesDir(), 'unsaved-linked-home'))).toBe(false)
    expect(readFileSync(join(sharedTarget, 'keep.jsonl'), 'utf8')).toBe('shared\n')

    // A folder created late before rmdir must survive and report private_history_kept.
    const lateHome = homeOf('a')
    mkdirSync(lateHome, { recursive: true })
    writeFileSync(join(lateHome, '.credentials.json'), 'login')
    writeFileSync(join(lateHome, 'trigger.tmp'), 'x')
    wsl.run.mockImplementation((spec: WslSpec) => {
      if (!spec.script || spec.args?.[0] !== join(profilesDir(), 'a')) {
        return runInGuest(spec)
      }
      return runInGuest({
        ...spec,
        script: `writer_home="$1/home"
rm() { command rm "$@"; case "$*" in *trigger.tmp*) mkdir -p "$writer_home/projects"; printf 'late\\n' > "$writer_home/projects/late chat.jsonl" ;; esac; }
${spec.script}`
      })
    })
    await removalService().removeAccount('a')
    expect(readFileSync(join(lateHome, 'projects', 'late chat.jsonl'), 'utf8')).toBe('late\n')
    expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
      result: 'private_history_kept'
    })
  })

  it('reports WSL deletion failures, treats history link records as links, and cleans up late temporary credentials', async () => {
    await select('b')
    const unsaved = homeOf('unsaved-link-record')
    mkdirSync(unsaved, { recursive: true })
    writeFileSync(join(unsaved, 'history.jsonl.orca-profile-link'), '1:2\n')
    await service.removeAccountFolder('unsaved-link-record', target())
    expect(existsSync(join(profilesDir(), 'unsaved-link-record'))).toBe(false)

    const savedHome = homeOf('a')
    mkdirSync(savedHome, { recursive: true })
    writeFileSync(join(savedHome, 'history.jsonl.orca-profile-link'), '1:2\n')
    writeFileSync(join(savedHome, 'trigger.tmp'), 'x')
    wsl.run.mockImplementation((spec: WslSpec) => {
      if (!spec.script || spec.args?.[0] !== join(profilesDir(), 'a')) {
        return runInGuest(spec)
      }
      return runInGuest({
        ...spec,
        script: `writer_home="$1/home"
rm() { command rm "$@"; case "$*" in *trigger.tmp*) printf 'late-tok' > "$writer_home/.credentials.json.tmp.1234" ;; esac; }
${spec.script}`
      })
    })
    await removalService().removeAccount('a')
    expect(existsSync(join(savedHome, '.credentials.json.tmp.1234'))).toBe(false)
    expect(existsSync(join(savedHome, 'history.jsonl.orca-profile-link'))).toBe(true)
    expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
      result: 'no_private_history'
    })

    if (process.getuid?.() !== 0) {
      wsl.track.mockClear()
      wsl.run.mockReset().mockImplementation((spec: WslSpec) => runInGuest(spec))
      const lockedHome = homeOf('b')
      mkdirSync(lockedHome, { recursive: true })
      writeFileSync(join(lockedHome, 'settings.json'), '{}')
      const accounts = removalService()
      chmodSync(lockedHome, 0o500)
      try {
        const result = await accounts.removeAccount('b')
        expect(result.accounts.map(({ id }) => id)).toEqual(['a'])
        expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
          result: 'cleanup_failed'
        })
      } finally {
        chmodSync(lockedHome, 0o700)
      }

      wsl.track.mockClear()
      const lockedReauth = join(profilesDir(), 'a', '.reauth-locked')
      mkdirSync(lockedReauth, { recursive: true })
      writeFileSync(join(lockedReauth, '.credentials.json.tmp.5678'), 'locked-tok')
      chmodSync(lockedReauth, 0o500)
      try {
        await expect(accounts.removeAccount('a')).rejects.toThrow('delete')
        expect(accounts.listAccounts().accounts.map(({ id }) => id)).toEqual(['a'])
        expect(wsl.track).toHaveBeenCalledWith('claude_account_removed', {
          result: 'cleanup_failed'
        })
      } finally {
        chmodSync(lockedReauth, 0o700)
      }
      await accounts.removeAccount('a')
      expect(existsSync(join(lockedReauth, '.credentials.json.tmp.5678'))).toBe(false)
    }
  })

  it('batches WSL deletions with constant rm count at 10 and 100 entries, handles special names, and catches temp-to-login renames', async () => {
    await select('b')
    const sharedTarget = join(wsl.home, 'shared-batch-target')
    mkdirSync(sharedTarget, { recursive: true })
    writeFileSync(join(sharedTarget, 'keep.jsonl'), 'shared\n')

    const countCancelCommands = async (id: string, extraLinks: number) => {
      const h = homeOf(id)
      mkdirSync(h, { recursive: true })
      for (const dir of [
        'projects',
        'session-env',
        'file-history',
        'shell-snapshots',
        'todos',
        'paste-cache',
        'tasks',
        'plans',
        'transcripts',
        'history.jsonl'
      ]) {
        symlinkSync(sharedTarget, join(h, dir))
      }
      for (let i = 0; i < extraLinks; i += 1) {
        symlinkSync(sharedTarget, join(h, `extra-link-${i}`))
      }
      const log = join(wsl.home, `cmd-log-${id}.txt`)
      wsl.run.mockImplementation((spec: WslSpec) => {
        if (!spec.script) {
          return runInGuest(spec)
        }
        return runInGuest({
          ...spec,
          script: `rm() { echo rm >> "${log}"; command rm "$@"; }
rmdir() { echo rmdir >> "${log}"; command rmdir "$@"; }
${spec.script}`
        })
      })
      await service.removeAccountFolder(id, target())
      expect(existsSync(join(profilesDir(), id))).toBe(false)
      return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length
    }

    const count10 = await countCancelCommands('cancel-10', 10)
    const count100 = await countCancelCommands('cancel-100', 100)
    expect(count100).toBe(count10)
    expect(count10).toBeLessThanOrEqual(4)
    expect(readFileSync(join(sharedTarget, 'keep.jsonl'), 'utf8')).toBe('shared\n')

    // Tricky filenames (spaces, leading dashes, newlines) deleted without touching kept history.
    wsl.run.mockReset().mockImplementation((spec: WslSpec) => runInGuest(spec))
    const specialHome = homeOf('a')
    mkdirSync(join(specialHome, 'projects'), { recursive: true })
    writeFileSync(join(specialHome, 'projects', 'keep.jsonl'), 'keep-special\n')
    symlinkSync(sharedTarget, join(specialHome, 'transcripts'))
    for (const name of ['file with spaces.txt', '-leading-dash', 'line1\nline2']) {
      writeFileSync(join(specialHome, name), 'drop')
    }
    for (const name of ['link with spaces', '-link-dash', 'link\nnewline']) {
      symlinkSync(sharedTarget, join(specialHome, name))
    }
    await removalService().removeAccount('a')
    expect(readFileSync(join(specialHome, 'projects', 'keep.jsonl'), 'utf8')).toBe('keep-special\n')
    expect(lstatSync(join(specialHome, 'transcripts')).isSymbolicLink()).toBe(true)
    expect(readdirSync(specialHome).sort()).toEqual(['projects', 'transcripts'])
    expect(readFileSync(join(sharedTarget, 'keep.jsonl'), 'utf8')).toBe('shared\n')

    // Temp login atomically renamed to .credentials.json during final sweep fails removal and keeps row.
    const raceHome = homeOf('b')
    mkdirSync(join(raceHome, 'projects'), { recursive: true })
    writeFileSync(join(raceHome, 'projects', 'first.jsonl'), 'keep-race\n')
    writeFileSync(join(raceHome, 'zz'), 'trigger')
    wsl.run.mockImplementation((spec: WslSpec) => {
      if (!spec.script || spec.args?.[0] !== join(profilesDir(), 'b')) {
        return runInGuest(spec)
      }
      return runInGuest({
        ...spec,
        script: `writer_home="$1/home"
rm() {
  case "$*" in
    *.credentials.json.tmp.abcdef12*) mv "$writer_home/.credentials.json.tmp.abcdef12" "$writer_home/.credentials.json" 2>/dev/null || true ;;
  esac
  command rm "$@"
  case "$*" in
    *zz*) printf 'tok' > "$writer_home/.credentials.json.tmp.abcdef12" ;;
  esac
}
${spec.script}`
      })
    })
    const accounts = removalService()
    await expect(accounts.removeAccount('b')).rejects.toThrow('delete')
    expect(accounts.listAccounts().accounts.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(existsSync(join(raceHome, '.credentials.json'))).toBe(true)
    expect(readFileSync(join(raceHome, 'projects', 'first.jsonl'), 'utf8')).toBe('keep-race\n')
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
    await service.prepareForClaudeLaunch(target(), 'push')
    hostWrote.resolve()
    await selecting
    expect(warn).not.toHaveBeenCalled()
    expect(pointer()).toBe(homeOf('b'))
  })
})
