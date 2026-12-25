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

const { waitForSlowWslStart } = await import('./slow-wsl-start-wait')
const { LegacyWslInspectNotStartedError } =
  await import('./legacy-wsl-runtime-auth-inspect-outcome')
const { fenceExitClosedPane } =
  await import('../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence')

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
let home: string
const wait = (error: unknown = new LegacyWslInspectNotStartedError('timeout')) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closed-pane check reads an empty store as holding no pane.
  waitForSlowWslStart({ store: {} as never, paneKey, distro: 'd', guestHomeLinuxPath: home, error })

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
    if (process.getuid?.() !== 0) {
      chmodSync(join(root, 'active'), 0)
      expect(await drainNeeded()).toBe(true)
      chmodSync(join(root, 'active'), 0o700)
    }
  }
)

it('ends wsl.exe and refuses the start when the pane closes', async () => {
  let ended = false
  wsl = ({ signal }) =>
    new Promise((resolve) =>
      signal!.addEventListener('abort', () => {
        ended = true
        resolve('')
      })
    )
  const waiting = wait()
  fenceExitClosedPane(paneKey)
  await expect(waiting).rejects.toThrow('terminal_pane_closed')
  expect(ended).toBe(true)
})
