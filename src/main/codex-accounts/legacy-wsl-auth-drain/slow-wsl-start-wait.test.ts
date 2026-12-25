import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

let wsl: (spec: WslSpec) => Promise<string | { code: number | null; timedOut: boolean }>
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
const worktreeId = 'repo::/work/app'
let home: string
const wait = async () => {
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
  'skips the drain only when it can see there is no old login or unfinished move',
  async () => {
    wsl = async ({ script, args }) =>
      execFileSync('sh', ['-c', script!, '--', ...args!], { encoding: 'utf8' })
    const root = join(home, '.local/share/orca/codex-runtime-home')
    const drainNeeded = async () => (await wait()).drainNeeded

    expect(await drainNeeded()).toBe(false)
    const plainHome = home
    mkdirSync(join(home, 'link'))
    home = `${home}/link/..`
    expect(await drainNeeded()).toBe(true)
    home = plainHome
    mkdirSync(join(root, 'home/sessions'), { recursive: true })
    expect(await drainNeeded()).toBe(false)
    const leftover = join(root, 'direct-home-auth-drain-v1.json.orca-drain-source')
    writeFileSync(leftover, '{}')
    expect(await drainNeeded()).toBe(true)
    rmSync(leftover)
    writeFileSync(join(root, 'direct-home-auth-drain-v1.json.orca-drain-session-watermark'), '')
    expect(await drainNeeded()).toBe(false)
    mkdirSync(join(root, 'active/wsl/home'), { recursive: true })
    writeFileSync(join(root, 'active/wsl/home/auth.json'), '{}')
    expect(await drainNeeded()).toBe(true)
    rmSync(join(root, 'active/wsl/home/auth.json'))
    expect(await drainNeeded()).toBe(false)
    if (process.getuid?.() !== 0) {
      // Searchable but not listable: a lookup of the name would fail, or say absent, without proof.
      chmodSync(join(root, 'active/wsl/home'), 0o300)
      expect(await drainNeeded()).toBe(true)
      chmodSync(join(root, 'active/wsl/home'), 0o700)
    }
  }
)

const login = (id: string) =>
  Buffer.from(createCodexAuthJson(`${id}@synthetic.test`, id, id)).toString('base64')
const repeats: [string, Awaited<ReturnType<typeof wsl>>[], string | null][] = [
  [
    'refuses Codex when the repeated drain hits a WSL host error',
    [{ code: 0xffffffff, timedOut: false }],
    'inspect failed (timeout)'
  ],
  [
    'starts Codex when the old login belongs to no current account',
    [`ORCA_DRAIN_INSPECT_STARTED\n${login('old')}\nmissing\n`, `present:${login('current')}\n`],
    null
  ]
]
it.each(repeats)('after a slow WSL start, %s', async (_name, repeat, refusal) => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  const scripts: string[] = []
  wsl = async ({ script }) => {
    scripts.push(script!)
    const answers = [{ code: null, timedOut: true }, 'ORCA_OLD_CODEX_LOGIN', ...repeat]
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
  const paneStartWatch = watchPaneStart({} as never, { paneKey, worktreeId })!

  const launch = runAsWslLaunchUserAct({ isWsl: true, passiveRestore: false, distro: 'd' }, () =>
    service.prepareForCodexLaunchAsync({ runtime: 'wsl', wslDistro: 'd' }, undefined, {
      paneStartWatch
    })
  )
  await (refusal
    ? expect(launch).rejects.toThrow(refusal)
    : expect(launch).resolves.toContain('.codex'))
  expect(scripts.length).toBeGreaterThanOrEqual(2 + repeat.length)
  expect(scripts[2]).toBe(scripts[0])
  paneStartWatch.stop()
  vi.restoreAllMocks()
  teardownRuntimeHomeTest()
})

const ends: [string, () => void, string][] = [
  ['the workspace sleeps', () => notifyWorkspaceSleep(worktreeId), 'was put to sleep'],
  [
    'the workspace is removed',
    () => notifyWorkspaceOwnershipGone('local', worktreeId),
    'terminal_pane_closed'
  ],
  [
    'the project is removed',
    () => notifyOwnershipItemGone({ kind: 'project', hostId: 'local', repoId: 'repo' }),
    'terminal_pane_closed'
  ],
  // Last: the fence it writes stays.
  ['the pane closes', () => fenceExitClosedPane(paneKey), 'terminal_pane_closed']
]
it.each(ends)('ends wsl.exe and refuses the start when %s', async (_when, end, reason) => {
  let ended = false
  wsl = ({ signal }) =>
    new Promise((resolve) =>
      signal!.addEventListener('abort', () => {
        ended = true
        resolve('')
      })
    )
  const waiting = wait()
  notifyWorkspaceSleep('repo::/work/other')
  notifyWorkspaceOwnershipGone('local', 'repo::/work/other')
  expect(ended).toBe(false)
  end()
  await expect(waiting).rejects.toThrow(reason)
  expect(ended).toBe(true)
})
