import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureLinuxTerminalOrcaCliShimDir } from './linux-terminal-orca-cli-shim'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeExecutable(path: string, body: string): void {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
}

function createShimFixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-cli-shim-'))
  roots.push(root)
  const resourcesPath = join(root, 'resources')
  mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
  writeExecutable(join(resourcesPath, 'bin', 'orca-ide'), 'echo "cli $*"')
  // An AppImage mount puts its Electron binary, also named orca-ide, on the inherited PATH.
  const appDir = join(root, 'appdir')
  mkdirSync(appDir)
  writeExecutable(join(appDir, 'orca-ide'), 'echo gui; exit 133')

  const options = { userDataPath: join(root, 'userData'), resourcesPath, appImagePath: null }
  const shimDir = ensureLinuxTerminalOrcaCliShimDir(options)
  if (!shimDir) {
    throw new Error('shim dir was not created')
  }
  const env = { ...process.env, PATH: `${shimDir}:${appDir}:/usr/bin:/bin` }
  const run = (command: string) => execFileSync('bash', ['-c', command], { env }).toString()
  return { options, shimDir, run }
}

describe.skipIf(process.platform === 'win32')('ensureLinuxTerminalOrcaCliShimDir', () => {
  it('routes the advertised orca-ide name to the CLI ahead of a same-named GUI binary', () => {
    const { options, shimDir, run } = createShimFixture()
    for (const command of ['orca', 'orca-ide']) {
      expect(run(`${command} claude-teams --x`)).toBe('cli claude-teams --x\n')
    }

    // Every PTY spawn re-ensures the shims; an unchanged one must not be republished.
    const inodes = () => ['orca', 'orca-ide'].map((name) => statSync(join(shimDir, name)).ino)
    const before = inodes()
    expect(ensureLinuxTerminalOrcaCliShimDir(options)).toBe(shimDir)
    expect(inodes()).toEqual(before)
  })

  it('makes the alias follow an orca shim rewritten by an older build', () => {
    const { run, shimDir } = createShimFixture()
    writeExecutable(join(shimDir, 'orca'), 'echo "older $*"')

    expect(run('orca-ide claude-teams')).toBe('older claude-teams\n')
  })

  it('restores both entries when the shim dir is deleted mid-session', () => {
    const { options, shimDir, run } = createShimFixture()
    rmSync(shimDir, { recursive: true })

    expect(ensureLinuxTerminalOrcaCliShimDir(options)).toBe(shimDir)
    for (const command of ['orca', 'orca-ide']) {
      expect(run(`${command} claude-teams`)).toBe('cli claude-teams\n')
    }
  })
})
