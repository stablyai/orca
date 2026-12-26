import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createSettings } from '../runtime-home/runtime-home-settings-test-fixtures'
import {
  createCodexAuthJson,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'
import type { WslSpec } from '../../wsl/execution/wsl-runner'

let wsl: (
  spec: WslSpec
) => Promise<string | { code: number | null; timedOut: boolean; stdout?: string }>
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async (spec: WslSpec) => {
    const answer = await wsl(spec)
    return typeof answer === 'string'
      ? { code: 0, timedOut: false, stdout: answer, stderr: '' }
      : { stdout: '', stderr: '', ...answer }
  }
}))

vi.mock(import('node:os'), async (original) => ({
  ...(await original()),
  homedir: () => testState.fakeHomeDir
}))

vi.mock('../../host/full-window-broadcast-port', async (original) => ({
  ...(await original<object>()),
  broadcastToAllWindows: () => {}
}))

const { waitForSlowWslStart } = await import('./slow-wsl-start-wait')
const { watchPaneStart } = await import('./pane-start-watch')
const { wslBootKilledForLaunch } = await import('./killed-wsl-boot')
const { LegacyWslInspectNotStartedError } =
  await import('./legacy-wsl-runtime-auth-inspect-outcome')
const { fenceExitClosedPane } =
  await import('../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence')

const { notifyWorkspaceSleep } = await import('../../runtime/terminal/stop/workspace-sleep-signal')
const { notifyOwnershipItemGone, notifyWorkspaceOwnershipGone } =
  await import('../../persistence/window-ownership-item-gone')

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
let home: string
const startPane = async (worktreeId = 'repo::/work/app', askedAt = 0) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
  const watch = watchPaneStart({} as never, { paneKey, worktreeId, askedAt })!
  const error = new LegacyWslInspectNotStartedError('timeout')
  return waitForSlowWslStart({ watch, distro: 'd', guestHomeLinuxPath: home, error }).finally(
    watch.stop
  )
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'slow-wsl-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')(
  'skips the drain only when the look proves there is no old login',
  async () => {
    wsl = async ({ script, args }) => {
      const { status, stdout } = spawnSync('sh', ['-c', script!, '--', ...args!], {
        encoding: 'utf8',
        env: { HOME: '/nonexistent', PATH: process.env.PATH }
      })
      return { code: status, timedOut: false, stdout }
    }
    const legacyHome = join(home, '.local/share/orca/codex-runtime-home/home')
    expect(await startPane()).toMatchObject({ drainNeeded: false })
    mkdirSync(join(legacyHome, '..'), { recursive: true })
    symlinkSync(join(home, 'gone'), legacyHome)
    await expect(startPane()).rejects.toThrow('timeout')
    rmSync(legacyHome)
    mkdirSync(legacyHome)
    writeFileSync(join(legacyHome, 'auth.json'), '{}')
    expect(await startPane()).toMatchObject({ drainNeeded: true })
  }
)

const login = (id: string) =>
  Buffer.from(createCodexAuthJson(`${id}@synthetic.test`, id, id)).toString('base64')
const oldLogin = `ORCA_DRAIN_INSPECT_STARTED\n${login('old')}\nmissing\n`
const timedOut = { code: null, timedOut: true }
const loginLeft = 'ORCA_WSL_ANSWERED\nORCA_LEGACY_SIGN_IN_LEFT\n'

/** Codex launches in panes of one distro whose first wsl.exe times out; `repeat` answers after that. */
const slowLaunches = async (
  repeat: ReturnType<typeof wsl>[],
  getSettings = () => createSettings(),
  first: (Awaited<ReturnType<typeof wsl>> | Promise<string>)[] = [timedOut, loginLeft]
) => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  const scripts: string[] = []
  const answers = [...first, ...repeat]
  wsl = async ({ script }) => {
    scripts.push(script!)
    return answers[scripts.length - 1] ?? ''
  }
  // After the setup, which resets the modules.
  const { CodexRuntimeHomeService } = await import('../runtime-home-service')
  const { runAsWslLaunchUserAct } = await import('../../wsl/discovery/wsl-background-exec-gate')
  const { rememberWslHome } = await import('../../wsl/discovery/wsl-home-cache')
  rememberWslHome('d', '\\\\wsl.localhost\\d\\home\\u')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only getSettings here.
  const service = new CodexRuntimeHomeService({ getSettings } as never)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const launch = (key = paneKey, askedAt = 0) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
    const paneStartWatch = watchPaneStart({} as never, {
      paneKey: key,
      worktreeId: 'repo::/work/app',
      askedAt
    })!
    const outcome = runAsWslLaunchUserAct({ isWsl: true, passiveRestore: false, distro: 'd' }, () =>
      service.prepareForCodexLaunchAsync({ runtime: 'wsl', wslDistro: 'd' }, undefined, {
        paneStartWatch
      })
    )
      .then(
        (home) => `starts in ${home}`,
        (error: Error) => error.message
      )
      .finally(paneStartWatch.stop)
    return { outcome, paneStartWatch }
  }
  return { launch, scripts }
}
const endLaunches = (): void => {
  vi.restoreAllMocks()
  teardownRuntimeHomeTest()
}

it('refuses Codex when the drain repeated after a slow WSL start hits a WSL host error', async () => {
  const { launch, scripts } = await slowLaunches([
    Promise.resolve({ code: 0xffffffff, timedOut: false })
  ])
  expect(await launch().outcome).toContain('inspect failed (timeout)')
  expect(scripts[2]).toBe(scripts[0])
  endLaunches()
})

const joins: [string, Awaited<ReturnType<typeof wsl>>, string][] = [
  ['refuses both when whose login it is stays unknown', timedOut, 'inspect failed (timeout)'],
  ['starts both when the login is of no current account', `present:${login('current')}\n`, 'starts']
]
it.each(joins)('a pane joining a repeated drain: %s', async (_name, destination, expected) => {
  const read = Promise.withResolvers<typeof destination>()
  const { launch, scripts } = await slowLaunches([Promise.resolve(oldLogin), read.promise])
  const first = launch()
  await vi.waitFor(() => expect(scripts).toHaveLength(4))
  const joining = launch('tab:22222222-2222-4222-8222-222222222222')
  await vi.waitFor(() => expect(joining.paneStartWatch.waited).toBe('drain'))
  read.resolve(destination)

  expect(await first.outcome).toContain(expected)
  expect(await joining.outcome).toContain(expected)
  if (expected !== 'starts') {
    expect(scripts).toHaveLength(4)
  }
  endLaunches()
})

const withAccount = (id: string) => {
  const wslLinuxHomePath = `/home/u/.local/share/orca/codex-accounts/${id}/home`
  const account = {
    id,
    email: `${id}@synthetic.test`,
    managedHomePath: `\\\\wsl.localhost\\d${wslLinuxHomePath.replaceAll('/', '\\')}`,
    managedHomeRuntime: 'wsl' as const,
    wslDistro: 'd',
    wslLinuxHomePath,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  return createSettings({
    codexManagedAccounts: [account],
    activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { d: id } }
  })
}

it.each([
  ['while the first one waits for WSL', 2],
  ['while the shared check runs', 4]
])('starts a pane opened after an account switch %s', async (_when, switchedAfter) => {
  const look = Promise.withResolvers<string>()
  const read = Promise.withResolvers<typeof timedOut>()
  let settings = createSettings()
  const { launch, scripts } = await slowLaunches(
    [Promise.resolve(oldLogin), read.promise, Promise.resolve(oldLogin)],
    () => settings,
    [timedOut, look.promise]
  )
  const first = launch()
  await vi.waitFor(() => expect(scripts).toHaveLength(2))
  if (switchedAfter === 2) {
    settings = withAccount('b')
  }
  look.resolve(loginLeft)
  await vi.waitFor(() => expect(scripts).toHaveLength(4))
  settings = withAccount('b')
  const joining = launch('tab:22222222-2222-4222-8222-222222222222')
  await vi.waitFor(() => expect(joining.paneStartWatch.waited).toBe('drain'))
  read.resolve(timedOut)

  expect(await first.outcome).toContain('inspect failed (timeout)')
  expect(await joining.outcome).toMatch(/starts in .*codex-accounts\\b\\home/)
  expect(scripts[4]).toBe(scripts[0])
  endLaunches()
})

it('counts a WSL boot killed by the repeated check as one main never kills', async () => {
  const { launch } = await slowLaunches([Promise.resolve(timedOut)])
  expect(await launch().outcome).toContain('inspect failed (timeout)')
  const { wslBootKilledForLaunch } = await import('./killed-wsl-boot')
  expect(wslBootKilledForLaunch('d')).toBe(true)
  endLaunches()
})

it('shares one repeated check between panes that waited, also after an account switch', async () => {
  const look = Promise.withResolvers<string>()
  let settings = createSettings()
  const { launch, scripts } = await slowLaunches(
    [look.promise, Promise.resolve(oldLogin), Promise.resolve(timedOut)],
    () => settings,
    [timedOut, look.promise]
  )
  const panes = [launch(), launch('tab:22222222-2222-4222-8222-222222222222')]
  await vi.waitFor(() => expect(scripts).toHaveLength(3))
  settings = withAccount('b')
  look.resolve(loginLeft)
  for (const pane of panes) {
    expect(await pane.outcome).toContain('inspect failed (timeout)')
  }
  // One inspect timed out for both, two looks, then one inspect and one read.
  expect(scripts).toHaveLength(5)
  endLaunches()
})

it('refuses Codex when an account came while the login was matched to another home', async () => {
  let settings = createSettings()
  const read = Promise.withResolvers<string>()
  const { launch, scripts } = await slowLaunches(
    [Promise.resolve(oldLogin), read.promise],
    () => settings
  )
  const { outcome } = launch()
  await vi.waitFor(() => expect(scripts).toHaveLength(4))
  settings = withAccount('old')
  read.resolve(`present:${login('old')}\n`)
  expect(await outcome).toContain('inspect failed (timeout)')
  expect(scripts).toHaveLength(4)
  endLaunches()
})

const killed: [string, boolean, number, string, 'start' | undefined][] = [
  ['a wait, which main never does', true, Number.MAX_SAFE_INTEGER, 'inspect failed', 'start'],
  ["this launch's own earlier step", false, 0, 'inspect failed', 'start'],
  ["another launch's inspect, as on main", false, Number.MAX_SAFE_INTEGER, 'starts', undefined]
]
it.each(killed)(
  'when wsl.exe fails because the WSL boot was killed by %s',
  async (_by, byWait, askedAt, expected, waited) => {
    const { launch } = await slowLaunches(
      [Promise.resolve(oldLogin), Promise.resolve(timedOut)],
      undefined,
      [{ code: 0xffffffff, timedOut: false }, loginLeft]
    )
    const { noteKilledWslBoot } = await import('./killed-wsl-boot')
    noteKilledWslBoot('d', byWait)
    const { outcome, paneStartWatch } = launch(paneKey, askedAt)
    expect(await outcome).toContain(expected)
    expect(paneStartWatch.waited).toBe(waited)
    endLaunches()
  }
)

it("does not take an ordinary drain's word for a login it can't settle", async () => {
  const look = Promise.withResolvers<string>()
  const read = Promise.withResolvers<string>()
  const getSettings = vi.fn(() => createSettings())
  const { launch, scripts } = await slowLaunches(
    [Promise.resolve(oldLogin), read.promise, Promise.resolve(oldLogin), Promise.resolve(timedOut)],
    getSettings,
    [timedOut, look.promise]
  )
  const waiting = launch()
  await vi.waitFor(() => expect(scripts).toHaveLength(2))
  const ordinary = launch('tab:22222222-2222-4222-8222-222222222222')
  await vi.waitFor(() => expect(scripts).toHaveLength(4))
  getSettings.mockClear()
  look.resolve(loginLeft)
  // The repeat reads the accounts just before it meets the ordinary drain.
  await vi.waitFor(() => expect(getSettings).toHaveBeenCalled())
  await vi.dynamicImportSettled()
  read.resolve(`present:${Buffer.from('{"tokens":').toString('base64')}\n`)

  expect(await ordinary.outcome).toContain('starts')
  expect(await waiting.outcome).toContain('inspect failed (timeout)')
  expect(scripts).toHaveLength(6)
  endLaunches()
})

it('refuses a start asked for before the workspace slept, not one asked for after', async () => {
  const worktreeId = 'repo::/work/just-slept'
  wsl = async () => 'ORCA_WSL_ANSWERED\nORCA_NO_LEGACY_SIGN_IN\n'
  notifyWorkspaceSleep(worktreeId)
  await expect(startPane(worktreeId)).rejects.toThrow('was put to sleep')
  expect(await startPane(worktreeId, Number.MAX_SAFE_INTEGER)).toMatchObject({ drainNeeded: false })
})

const ends: [string, (worktreeId: string) => void, string][] = [
  ['the workspace sleeps', notifyWorkspaceSleep, 'was put to sleep'],
  [
    'the workspace is removed',
    (worktreeId) => notifyWorkspaceOwnershipGone('local', worktreeId),
    'archived or removed'
  ],
  [
    'the project is removed',
    () => notifyOwnershipItemGone({ kind: 'project', hostId: 'local', repoId: 'repo' }),
    'archived or removed'
  ],
  // Last: the fence it writes stays.
  ['the pane closes', () => fenceExitClosedPane(paneKey), 'terminal_pane_closed']
]
it.each(ends)('ends wsl.exe and refuses the start when %s', async (when, end, reason) => {
  const worktreeId = `repo::/work/${when}`
  let ended = false
  wsl = ({ signal }) =>
    new Promise((resolve) =>
      signal!.addEventListener('abort', () => {
        ended = true
        resolve('')
      })
    )
  const waiting = startPane(worktreeId)
  notifyWorkspaceSleep('repo::/work/other')
  notifyWorkspaceOwnershipGone('local', 'repo::/work/other')
  expect(ended).toBe(false)
  end(worktreeId)
  await expect(waiting).rejects.toThrow(reason)
  expect(ended).toBe(true)
  expect(wslBootKilledForLaunch('d')).toBe(true)
})
