import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CodexManagedHomePath } from './codex-managed-home-path'
import { isMissingManagedCodexHome } from './host-codex-managed-home-ownership'

const roots: string[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) {
    chmodSync(join(root, 'hidden'), 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

// Runs the distro check in local bash; permission bits do not bind root and Windows has no bash here.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'does not report a WSL home behind a symlink into an unsearchable folder as missing',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-wsl-absence-'))
    roots.push(root)
    const home = join(root, 'home')
    const accounts = join(root, 'hidden', 'codex-accounts')
    mkdirSync(join(accounts, 'acc', 'home'), { recursive: true })
    writeFileSync(join(accounts, 'acc', 'home', '.orca-managed-home'), 'acc\n')
    mkdirSync(join(home, '.local', 'share', 'orca'), { recursive: true })
    symlinkSync(accounts, join(home, '.local', 'share', 'orca', 'codex-accounts'))
    chmodSync(join(root, 'hidden'), 0o000)

    const paths = new CodexManagedHomePath(async (_distro, script) => {
      const run = spawnSync('bash', ['-c', script], { env: { HOME: home }, encoding: 'utf8' })
      if (run.status !== 0) {
        throw new Error(`exit ${run.status}`)
      }
      return run.stdout
    })
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const wslPath = (account: string) =>
      `//wsl.localhost/Ubuntu${home}/.local/share/orca/codex-accounts/${account}/home`

    const hidden = await Promise.resolve(paths.assert(wslPath('acc'), 'acc')).catch((e) => e)
    expect(isMissingManagedCodexHome(hidden)).toBe(false)

    chmodSync(join(root, 'hidden'), 0o700)
    const absent = await Promise.resolve(paths.assert(wslPath('gone'), 'gone')).catch((e) => e)
    expect(isMissingManagedCodexHome(absent)).toBe(true)
  }
)

it.skipIf(process.platform === 'win32')(
  'proves in the distro that a WSL home whose cleanup removed its marker holds no login',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-wsl-absence-'))
    roots.push(root)
    mkdirSync(join(root, 'hidden'))
    const accountHome = join(root, '.local', 'share', 'orca', 'codex-accounts', 'acc', 'home')
    mkdirSync(accountHome, { recursive: true })
    // What cleanup leaves when history keeps the home: no marker and no auth.json.
    writeFileSync(join(accountHome, 'history.jsonl'), '{}\n')
    const paths = new CodexManagedHomePath(async (_distro, script) => {
      const run = spawnSync('bash', ['-c', script], { env: { HOME: root }, encoding: 'utf8' })
      if (run.status !== 0) {
        throw new Error(`exit ${run.status}`)
      }
      return run.stdout
    })
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const wslPath = `//wsl.localhost/Ubuntu${accountHome}`

    expect(await paths.hasNoLogin(wslPath, 'acc')).toBe(true)
    expect(await paths.hasNoLogin(wslPath, 'other')).toBe(false)
    writeFileSync(join(accountHome, 'auth.json'), '{}')
    expect(await paths.hasNoLogin(wslPath, 'acc')).toBe(false)
  }
)
