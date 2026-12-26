import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ClaudeManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type * as DistroCatalog from '../wsl/discovery/distro-catalog'
import { listRunningWslDistrosAsync } from '../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../wsl/discovery/wsl-running-distro-cache'
import type { WslSpec } from '../wsl/execution/wsl-runner'
import { ClaudeRuntimeAuthService } from './runtime-auth-service'

/** `running` null: `wsl --list --running` fails. */
const wsl = vi.hoisted((): { running: string[] | null; home: string; run: Mock } => ({
  running: [],
  home: '',
  run: vi.fn()
}))
vi.mock('../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHomeAsync: async () => `\\\\wsl.localhost\\Ubuntu${wsl.home.replaceAll('/', '\\')}`,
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
  runWslGuestNodeHelper: async () => ''
}))

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.invalid`,
  managedAuthPath: '',
  managedAuthRuntime: 'wsl',
  wslDistro: 'Ubuntu',
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const target = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
const platform = process.platform
let selected: string
let service: ClaudeRuntimeAuthService

const profilesDir = () => join(wsl.home, '.local/share/orca/claude-profiles')
const pointer = () => {
  const file = join(profilesDir(), 'selected-wsl-made-up-data')
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}
const homeOf = (id: string) => join(profilesDir(), id, 'home')
const select = (id: string) => {
  selected = id
  return service.syncForCurrentSelection(target)
}

/** Runs the guest script for real; it gets its input once `stdin` resolves. */
function runInGuest(spec: WslSpec, stdin?: Promise<void>) {
  const { promise, resolve } = Promise.withResolvers<object>()
  const child = spawn('sh', ['-c', spec.script ?? '', 'sh', ...(spec.args ?? [])])
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('close', (code) => resolve({ code, stdout: '', stderr, timedOut: false }))
  void Promise.resolve(stdin).then(() => child.stdin.end(spec.input ?? ''))
  return promise
}

describe.skipIf(platform === 'win32')('a Claude account selected for a WSL distro', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    wsl.home = mkdtempSync(join(tmpdir(), 'orca-made-up-distro-'))
    wsl.running = []
    wsl.run.mockReset().mockImplementation((spec: WslSpec) => runInGuest(spec))
    installFakeAppEnvironment({ getPath: () => join(wsl.home, 'made-up-data') })
    selected = 'a'
    Object.defineProperty(process, 'platform', { value: 'win32' })
    service = new ClaudeRuntimeAuthService({
      getSettings: () => ({
        ...getDefaultSettings(wsl.home),
        claudeManagedAccounts: [account('a'), account('b')],
        activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: selected } }
      })
    })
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
    wsl.running = ['Ubuntu']
    await service.publishAll()
    wsl.run.mockClear()
    wsl.running = list
    await select('b')
    await select('a')
    await select('b')
    expect(wsl.run).not.toHaveBeenCalled()

    // Any later list that names it, past the wait after a failed one.
    vi.setSystemTime(Date.now() + 600_000)
    wsl.running = ['Ubuntu']
    await listRunningWslDistrosAsync()
    await vi.waitFor(() => expect(pointer()).toBe(homeOf('b')))
  })

  it('reaches the distro although its host is given the account at the same moment', async () => {
    wsl.running = ['Ubuntu']
    const hostWrote = Promise.withResolvers<void>()
    wsl.run.mockImplementationOnce((spec: WslSpec) => runInGuest(spec, hostWrote.promise))
    const warn = vi.spyOn(console, 'warn')
    const selecting = select('b')
    await vi.waitFor(() =>
      expect(readdirSync(profilesDir()).filter((name) => name.endsWith('.tmp'))).toHaveLength(1)
    )
    await service.prepareForClaudeLaunch(target, 'push')
    hostWrote.resolve()
    await selecting
    expect(warn).not.toHaveBeenCalled()
    expect(pointer()).toBe(homeOf('b'))
  })
})
