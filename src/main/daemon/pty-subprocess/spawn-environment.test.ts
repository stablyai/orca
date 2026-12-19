import { afterEach, expect, it, vi } from 'vitest'
import { WINDOWS_SAFE_PATH_MAX_CHARS } from '../../../shared/shell/launch/windows-path-budget'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { createDaemonPtyEnvironment, finalizeDaemonPtyEnvironment } from './spawn-environment'
import type { PtySubprocessOptions } from './pty-subprocess'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('drops the inherited Chromium crashpad pipe but keeps an explicit one (#19792)', () => {
  vi.stubEnv('Chrome_Crashpad_Pipe_Name', '\\\\.\\pipe\\crashpad_999999_DEADBEEFCAFEBABE')

  const env = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    env: { CHROME_CRASHPAD_PIPE_NAME: 'explicit' }
  })

  expect(
    Object.entries(env).filter(([key]) => key.toUpperCase() === 'CHROME_CRASHPAD_PIPE_NAME')
  ).toEqual([['CHROME_CRASHPAD_PIPE_NAME', 'explicit']])
})

it.skipIf(process.platform !== 'win32')(
  'exports the pane handle from a daemon PowerShell PTY (#49580)',
  () => {
    const opts = {
      sessionId: 'pane',
      cols: 80,
      rows: 24,
      cwd: 'C:\\work',
      shellOverride: 'powershell.exe',
      env: { ORCA_TERMINAL_HANDLE: 'term_daemon', ORCA_RUNTIME_SOURCE_ID: 'install-1' }
    }
    const env = createDaemonPtyEnvironment(opts)
    createPtyShellLaunchPlan(opts, env)

    expect(env.WSLENV?.split(':')).toEqual(
      expect.arrayContaining(['ORCA_TERMINAL_HANDLE/u', 'ORCA_RUNTIME_SOURCE_ID/u'])
    )
  }
)

it('suppresses the Oh-My-Zsh update prompt only for startup commands, keeping caller overrides', () => {
  vi.stubEnv('DISABLE_AUTO_UPDATE', undefined)
  const launchEnv = (opts: Partial<PtySubprocessOptions>): Record<string, string> => {
    const spawn = { sessionId: 'pane', cols: 80, rows: 24, ...opts }
    const env = createDaemonPtyEnvironment(spawn)
    createPtyShellLaunchPlan(spawn, env)
    return env
  }

  expect(launchEnv({ command: 'codex' }).DISABLE_AUTO_UPDATE).toBe('true')
  expect(launchEnv({}).DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(
    launchEnv({ command: 'codex', envToDelete: ['DISABLE_AUTO_UPDATE'] }).DISABLE_AUTO_UPDATE
  ).toBeUndefined()
  expect(
    launchEnv({ command: 'codex', env: { DISABLE_AUTO_UPDATE: 'false' } }).DISABLE_AUTO_UPDATE
  ).toBe('false')
})

it('strips the compatibility layer Windows applied to Orca.exe before spawning a pane (#58145)', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('__COMPAT_LAYER', 'DetectorsAppHealth')

  const env = createDaemonPtyEnvironment({ sessionId: 'pane', cols: 80, rows: 24 })

  expect(env.__COMPAT_LAYER).toBeUndefined()
})

it('strips legacy terminal shim directories before bounding Windows PATH', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const legacyShimDir = 'C:\\Users\\me\\AppData\\Roaming\\orca\\orca-terminal-attribution\\win32'
  const tailTool = 'C:\\RealTool\\bin'
  const entries = ['C:\\Windows\\System32']
  let baseLength = entries[0].length + 1 + tailTool.length
  let index = 0
  while (baseLength + 70 < WINDOWS_SAFE_PATH_MAX_CHARS) {
    const entry = `C:\\Tools\\Dir_${String(index++).padStart(4, '0')}_${'x'.repeat(45)}`
    entries.push(entry)
    baseLength += entry.length + 1
  }
  entries.push(tailTool)
  const withoutShim = entries.join(';')
  const withShim = [legacyShimDir, ...entries].join(';')
  expect(withoutShim.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  expect(withShim.length).toBeGreaterThan(WINDOWS_SAFE_PATH_MAX_CHARS)

  const env: Record<string, string> = {
    SystemRoot: 'C:\\Windows',
    PATH: withShim
  }
  finalizeDaemonPtyEnvironment(env, undefined)

  const segments = env.PATH.split(';')
  expect(segments).not.toContain(legacyShimDir)
  expect(segments).toContain(tailTool)
  expect(env.PATH.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
})
