import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { prepareDevCliTerminalWrappers } from './dev-cli-terminal-wrapper.mjs'

const isWindows = process.platform === 'win32'
const root = mkdtempSync(path.join(tmpdir(), 'dev-cli-terminal-wrapper-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const repoRoot = path.join(root, 'checkout')
const userDataPath = path.join(root, 'profile')
const cliPath = path.join(repoRoot, 'out', 'cli', 'index.js')
const productionBin = path.join(root, 'production-bin')
const productionMarker = path.join(root, 'production-ran')
mkdirSync(productionBin, { recursive: true })
const productionScript = `#!/bin/sh\nprintf production >> "${productionMarker}"\n`
writeFileSync(
  path.join(productionBin, isWindows ? 'orca.cmd' : 'orca'),
  isWindows ? `@echo off\r\n echo production >> "${productionMarker}"\r\n` : productionScript,
  { mode: 0o755 }
)
if (isWindows) {
  writeFileSync(path.join(productionBin, 'orca.exe'), productionScript, { mode: 0o755 })
}

const { binDir } = prepareDevCliTerminalWrappers({
  repoRoot,
  userDataPath,
  electronExecutable: path.join(root, 'electron')
})

function envWithDevPath(extra = {}) {
  return {
    ...process.env,
    ...extra,
    PATH: binDir + path.delimiter + productionBin + path.delimiter + (process.env.PATH ?? '')
  }
}

function invokeDevCli(args, extraEnv = {}) {
  const env = envWithDevPath(extraEnv)
  if (isWindows) {
    const cmd =
      process.env.ComSpec ||
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
    return spawnSync(cmd, ['/d', '/c', 'orca', ...args], { cwd: root, env, encoding: 'utf8' })
  }
  return spawnSync('orca', args, { cwd: root, env, encoding: 'utf8' })
}

function findGitBash() {
  const candidates = [
    process.env.ORCA_TEST_GIT_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe'
  ]
  const git = spawnSync('where.exe', ['git'], { encoding: 'utf8' })
  for (const line of (git.stdout ?? '').split(/\r?\n/)) {
    if (!line.trim().toLowerCase().endsWith('git.exe')) {
      continue
    }
    const installRoot = path.dirname(path.dirname(line.trim()))
    candidates.push(path.join(installRoot, 'bin', 'bash.exe'))
    candidates.push(path.join(installRoot, 'usr', 'bin', 'bash.exe'))
  }
  for (const candidate of candidates.filter(Boolean)) {
    if (!existsSync(candidate)) {
      continue
    }
    const probe = spawnSync(candidate, ['-c', 'printf %s "$BASH_VERSION"'], { encoding: 'utf8' })
    if (probe.status === 0 && probe.stdout) {
      return candidate
    }
  }
  return null
}
const gitBash = isWindows ? findGitBash() : null

it('shadows an installed production orca with a build hint until the dev CLI exists', () => {
  rmSync(productionMarker, { force: true })
  rmSync(cliPath, { force: true })
  const result = invokeDevCli(['repo', 'list'])
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('pnpm run build:cli')
  expect(existsSync(productionMarker)).toBe(false)
})

it('routes to this checkout after the CLI is built without rewriting wrappers', () => {
  rmSync(productionMarker, { force: true })
  mkdirSync(path.dirname(cliPath), { recursive: true })
  writeFileSync(
    cliPath,
    'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), profile: process.env.ORCA_USER_DATA_PATH, dev: process.env.ORCA_DEV_CLI_INVOCATION }))'
  )
  const result = invokeDevCli(['repo', 'list'])
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({
    argv: ['repo', 'list'],
    profile: userDataPath,
    dev: '1'
  })
  expect(existsSync(productionMarker)).toBe(false)
})

it.skipIf(!isWindows)('preserves the real exit status when the parent defines ERRORLEVEL', () => {
  mkdirSync(path.dirname(cliPath), { recursive: true })
  for (const code of [0, 7]) {
    rmSync(productionMarker, { force: true })
    writeFileSync(cliPath, `process.exit(${code})`)
    const result = invokeDevCli([], { ERRORLEVEL: '42' })
    expect(result.status).toBe(code)
    expect(existsSync(productionMarker)).toBe(false)
  }
})

it.skipIf(!gitBash)('Git Bash selects the worktree shim over a native production orca.exe', () => {
  const runInGitBash = (script) =>
    spawnSync(gitBash, ['-c', script], { cwd: root, env: envWithDevPath(), encoding: 'utf8' })
  const which = runInGitBash('command -v orca')
  expect(which.status).toBe(0)
  expect(which.stdout.trim()).toContain('out/bin/orca')
  expect(which.stdout).not.toContain('production-bin')

  rmSync(productionMarker, { force: true })
  rmSync(cliPath, { force: true })
  const missing = runInGitBash('orca repo list')
  expect(missing.status).toBe(1)
  expect(missing.stderr).toContain('pnpm run build:cli')
  expect(existsSync(productionMarker)).toBe(false)

  mkdirSync(path.dirname(cliPath), { recursive: true })
  writeFileSync(cliPath, 'process.exit(7)')
  const built = runInGitBash('orca repo list')
  expect(built.status).toBe(7)
  expect(existsSync(productionMarker)).toBe(false)
})

it('preserves literal backslashes in POSIX wrappers on non-win32 platforms', () => {
  const posixRoot = mkdtempSync(path.join(tmpdir(), 'dev-cli-posix-literal-'))
  try {
    const literalCheckout = path.join(posixRoot, 'checkout\\literal')
    const literalProfile = path.join(posixRoot, 'profile\\literal')
    const literalElectron = path.join(posixRoot, 'electron\\literal')
    const { binDir: posixBinDir, userDataBinDir: posixUserDataBinDir } =
      prepareDevCliTerminalWrappers({
        repoRoot: literalCheckout,
        userDataPath: literalProfile,
        electronExecutable: literalElectron,
        platform: 'linux'
      })

    const expectedCli = path.join(literalCheckout, 'out', 'cli', 'index.js')
    for (const dir of [posixBinDir, posixUserDataBinDir]) {
      for (const name of ['orca', 'orca-dev']) {
        const script = readFileSync(path.join(dir, name), 'utf8')
        expect(script).toContain(`export ORCA_USER_DATA_PATH='${literalProfile}'`)
        expect(script).toContain(`export ORCA_APP_EXECUTABLE='${literalElectron}'`)
        expect(script).toContain(`if [ ! -f '${expectedCli}' ]; then`)
        expect(script).toContain(`exec node '${expectedCli}' "$@"`)
      }
    }

    if (!isWindows) {
      mkdirSync(path.dirname(expectedCli), { recursive: true })
      writeFileSync(
        expectedCli,
        'process.stdout.write(JSON.stringify({ profile: process.env.ORCA_USER_DATA_PATH, electron: process.env.ORCA_APP_EXECUTABLE }))'
      )
      const res = spawnSync(path.join(posixBinDir, 'orca'), [], {
        cwd: posixRoot,
        env: process.env,
        encoding: 'utf8'
      })
      expect(res.status).toBe(0)
      expect(JSON.parse(res.stdout)).toEqual({
        profile: literalProfile,
        electron: literalElectron
      })
    }
  } finally {
    rmSync(posixRoot, { recursive: true, force: true })
  }
})
