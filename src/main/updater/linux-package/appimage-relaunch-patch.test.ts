import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function extractWaitForOldProcessScript(): string {
  const patch = readFileSync(
    resolve(REPO_ROOT, 'config/patches/electron-updater@6.8.12.patch'),
    'utf8'
  )
  const match = patch.match(
    /\+ {12}const waitForOldProcess = \[\n([\s\S]*?)\n\+ {12}\]\.join\("\\n"\);/
  )
  if (!match) {
    throw new Error('Could not locate waitForOldProcess in electron-updater patch')
  }
  return match[1]
    .split('\n')
    .map((line) => {
      const literal = line.replace(/^\+\s*/, '').replace(/,\s*$/, '')
      return literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal)
    })
    .join('\n')
}

// Both suites run POSIX shell scripts that only ever execute on Linux installs.
describe.skipIf(process.platform === 'win32')('Linux AppImage relaunch helper patch', () => {
  it('relaunches once the old process is gone, including without procfs', () => {
    // The outer shell plays the old Orca process: it starts the helper with its own pid and exits,
    // so Linux reparents the helper; macOS has no /proc and must relaunch straight away.
    const output = execFileSync(
      '/bin/sh',
      ['-c', '/bin/sh -c "$HELPER" orca-appimage-update "$$" /bin/echo relaunched &'],
      {
        encoding: 'utf8',
        env: { ...process.env, HELPER: extractWaitForOldProcessScript() },
        timeout: 20_000
      }
    )
    expect(output.trim()).toBe('relaunched')
  })
})

// The script hardcodes /opt and /usr/bin; rebase them so it runs unprivileged against a scratch tree.
function runAfterInstall(root: string): void {
  const script = readFileSync(
    resolve(REPO_ROOT, 'resources/linux/packaging/after-install.sh'),
    'utf8'
  )
    .replaceAll('/opt/', `${root}/opt/`)
    .replaceAll('/usr/bin/orca-ide', `${root}/usr/bin/orca-ide`)
  execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: 'pipe' })
}

function installTree(directory: string): void {
  mkdirSync(join(directory, 'resources', 'bin'), { recursive: true })
  writeFileSync(join(directory, 'chrome-sandbox'), '')
  chmodSync(join(directory, 'chrome-sandbox'), 0o755)
  writeFileSync(join(directory, 'resources', 'bin', 'orca-ide'), '#!/bin/sh\n')
  chmodSync(join(directory, 'resources', 'bin', 'orca-ide'), 0o755)
}

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-after-install-'))
  tempRoots.push(root)
  mkdirSync(join(root, 'opt'), { recursive: true })
  mkdirSync(join(root, 'usr', 'bin'), { recursive: true })
  return root
}

describe.skipIf(process.platform === 'win32')('Linux after-install.sh packaging script', () => {
  it('never sets setuid or registers the CLI through a symlinked install root', () => {
    const root = scratchRoot()
    const outside = join(root, 'outside')
    installTree(outside)
    symlinkSync(outside, join(root, 'opt', 'Orca'))

    runAfterInstall(root)

    expect(statSync(join(outside, 'chrome-sandbox')).mode & 0o7777).toBe(0o755)
    expect(existsSync(join(root, 'usr', 'bin', 'orca-ide'))).toBe(false)
  })

  it('never registers the CLI through a symlinked resources directory', () => {
    const root = scratchRoot()
    const outside = join(root, 'outside')
    installTree(outside)
    const install = join(root, 'opt', 'Orca')
    mkdirSync(install)
    symlinkSync(join(outside, 'resources'), join(install, 'resources'))

    runAfterInstall(root)

    expect(existsSync(join(root, 'usr', 'bin', 'orca-ide'))).toBe(false)
  })
})
