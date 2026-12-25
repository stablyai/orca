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
const { LegacyWslInspectNotStartedError } =
  await import('./legacy-wsl-runtime-auth-inspect-outcome')
const { fenceExitClosedPane } =
  await import('../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence')

const { notifyWorkspaceSleep } = await import('../../runtime/terminal/stop/workspace-sleep-signal')
const { notifyOwnershipItemGone, notifyWorkspaceOwnershipGone } =
  await import('../../persistence/window-ownership-item-gone')

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
let home: string
const wait = async (worktreeId = 'repo::/work/app') => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
  const watch = watchPaneStart({} as never, { paneKey, worktreeId })!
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
    expect(await wait()).toEqual({ drainNeeded: false })
    mkdirSync(join(legacyHome, '..'), { recursive: true })
    symlinkSync(join(home, 'gone'), legacyHome)
    expect(await wait()).toEqual({ drainNeeded: true })
    rmSync(legacyHome)
    mkdirSync(legacyHome)
    writeFileSync(join(legacyHome, 'auth.json'), '{}')
    expect(await wait()).toEqual({ drainNeeded: true })
  }
)

const login = (id: string) =>
  Buffer.from(createCodexAuthJson(`${id}@synthetic.test`, id, id)).toString('base64')
const oldLogin = `ORCA_DRAIN_INSPECT_STARTED\n${login('old')}\nmissing\n`
const timedOut = { code: null, timedOut: true }

/** Codex launches in panes of one distro whose first wsl.exe times out; `repeat` answers after that. */
const slowLaunches = async (repeat: ReturnType<typeof wsl>[]) => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  const scripts: string[] = []
  const answers = [timedOut, 'ORCA_WSL_ANSWERED\nORCA_LEGACY_SIGN_IN_LEFT\n', ...repeat]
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
  const service = new CodexRuntimeHomeService({ getSettings: () => createSettings() } as never)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const launch = async (key = paneKey) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
    const paneStartWatch = watchPaneStart({} as never, {
      paneKey: key,
      worktreeId: 'repo::/work/app'
    })!
    const outcome = await runAsWslLaunchUserAct(
      { isWsl: true, passiveRestore: false, distro: 'd' },
      () =>
        service.prepareForCodexLaunchAsync({ runtime: 'wsl', wslDistro: 'd' }, undefined, {
          paneStartWatch
        })
    ).then(
      (home) => (home?.includes('.codex') ? 'starts' : 'no home'),
      (error: Error) => error.message
    )
    paneStartWatch.stop()
    return { outcome, waited: paneStartWatch.waited }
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
  expect((await launch()).outcome).toContain('inspect failed (timeout)')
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
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(scripts).toHaveLength(4)
  read.resolve(destination)

  expect(await first).toEqual({ outcome: expect.stringContaining(expected), waited: 'start' })
  expect(await joining).toEqual({ outcome: expect.stringContaining(expected), waited: 'drain' })
  if (expected !== 'starts') {
    expect(scripts).toHaveLength(4)
  }
  endLaunches()
})

it('refuses the start when the workspace slept just before the pane was watched', async () => {
  notifyWorkspaceSleep('repo::/work/just-slept')
  await expect(wait('repo::/work/just-slept')).rejects.toThrow('was put to sleep')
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
  const waiting = wait(worktreeId)
  notifyWorkspaceSleep('repo::/work/other')
  notifyWorkspaceOwnershipGone('local', 'repo::/work/other')
  expect(ended).toBe(false)
  end(worktreeId)
  await expect(waiting).rejects.toThrow(reason)
  expect(ended).toBe(true)
})
