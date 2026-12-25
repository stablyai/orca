import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslSpec } from '../../wsl/execution/wsl-runner'

let wsl: (spec: WslSpec) => Promise<string>
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async (spec: WslSpec) => ({ code: 0, timedOut: false, stdout: await wsl(spec) })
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
