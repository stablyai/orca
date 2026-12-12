import { afterEach, expect, it, vi } from 'vitest'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { createDaemonPtyEnvironment, rescrubDaemonPtyEnvironment } from './spawn-environment'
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

it('removes inherited Windows auth aliases without discarding an explicit replacement or restoring an Orca-owned home', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('OPENAI_API_KEY', undefined)
  vi.stubEnv('openai_api_key', 'synthetic-stale-key')
  vi.stubEnv('CODEX_HOME', 'C:\\synthetic\\stale')
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  vi.stubEnv('orCa_CodeX_Home', 'C:\\synthetic\\stale')
  const removed = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    envToDelete: ['OPENAI_API_KEY', 'ORCA_CODEX_HOME']
  })
  expect(removed.openai_api_key).toBeUndefined()
  expect(removed.OPENAI_API_KEY).toBeUndefined()
  expect(removed.CODEX_HOME).toBeUndefined()
  expect(removed.orCa_CodeX_Home).toBeUndefined()
  const newHome = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    env: { Codex_Home: 'C:\\synthetic\\replacement' },
    envToDelete: ['ORCA_CODEX_HOME']
  })
  expect(Object.entries(newHome).filter(([key]) => key.toUpperCase() === 'CODEX_HOME')).toEqual([
    ['Codex_Home', 'C:\\synthetic\\replacement']
  ])
  const newMarkedHome = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    env: {
      CODEX_HOME: 'C:\\synthetic\\replacement',
      ORCA_CODEX_HOME: 'C:\\synthetic\\replacement'
    },
    envToDelete: ['orca_codex_home']
  })
  expect(newMarkedHome.CODEX_HOME).toBe('C:\\synthetic\\replacement')
  expect(newMarkedHome.ORCA_CODEX_HOME).toBe('C:\\synthetic\\replacement')
  const replaced = createDaemonPtyEnvironment({
    sessionId: 'pane',
    cols: 80,
    rows: 24,
    env: { OPENAI_API_KEY: 'synthetic-explicit-key' },
    envToDelete: ['openai_api_key']
  })
  expect(replaced.openai_api_key).toBeUndefined()
  expect(replaced.OPENAI_API_KEY).toBe('synthetic-explicit-key')
})

it.each(['linux', 'win32'] as const)(
  'retires only the effective inherited OpenCode overlay on %s',
  (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    const original = process.env
    const primaryKey = platform === 'win32' ? 'OpenCode_Config_Dir' : 'OPENCODE_CONFIG_DIR'
    const sourceKey =
      platform === 'win32' ? 'Orca_OpenCode_Source_Config_Dir' : 'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
    try {
      for (const overlay of ['/synthetic/overlay', '/synthetic/data/opencode-hooks/shared']) {
        process.env = {
          ORCA_BACKGROUND_LAUNCH: '1',
          ORCA_USER_DATA_PATH: '/synthetic/data',
          [primaryKey]: overlay,
          [platform === 'win32' ? 'Orca_OpenCode_Config_Dir' : 'ORCA_OPENCODE_CONFIG_DIR']: overlay,
          [sourceKey]: '/synthetic/old-source'
        }
        for (const primary of [undefined, overlay, '/synthetic/custom']) {
          for (const source of [undefined, '/synthetic/new-source']) {
            const opts = {
              sessionId: 'pane',
              cols: 80,
              rows: 24,
              env: {
                ...(primary !== undefined && { [primaryKey]: primary }),
                ...(source !== undefined && { [sourceKey]: source })
              },
              envToDelete: [
                platform === 'win32' ? 'orca_opencode_config_dir' : 'ORCA_OPENCODE_CONFIG_DIR'
              ]
            }
            const env = createDaemonPtyEnvironment(opts)
            const expected =
              primary === '/synthetic/custom' ? primary : (source ?? '/synthetic/old-source')
            expect(env.OPENCODE_CONFIG_DIR).toBe(expected)
            rescrubDaemonPtyEnvironment(env, opts)
            expect(env.OPENCODE_CONFIG_DIR).toBe(expected)
            expect(
              Object.keys(env).some((key) => key.toUpperCase() === 'ORCA_OPENCODE_CONFIG_DIR')
            ).toBe(false)
          }
        }
      }
    } finally {
      process.env = original
    }
  }
)
