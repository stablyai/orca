import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { mimoCodeHookService } from '../../mimo/hook-service'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import {
  ORCA_MANAGED_EXTENSION_MARKER,
  piTitlebarExtensionService
} from '../../pi/managed-extensions/titlebar-extension-service'
import {
  DEFAULT_ASYNC_PLUGIN_FS,
  installPluginAgentHookAsync,
  runSerializedPluginHookInstall,
  waitForPendingPluginHookInstalls,
  type AsyncPluginFs,
  type PluginAgentHookTarget
} from './plugin-agent-hook-install'

const tempDirs: string[] = []
let userDataDir = ''
let homeDir = ''

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  const root = makeTempDir('orca-plugin-hooks-')
  userDataDir = join(root, 'user-data')
  homeDir = join(root, 'home')
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  setAppEnvironment({
    isPackaged: () => false,
    getPath: (name) => (name === 'userData' ? userDataDir : homeDir),
    getAppPath: () => root,
    getVersion: () => '0.0.0-test',
    onWillQuit: () => () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const v3CliSettings = {
  agentHookAdmission: { version: 3 as const, phase: 'awaiting_launch' as const },
  agentStatusHooksEnabled: true,
  agentDefaultSurface: 'terminal' as const
}

const foundCli = (agent: PluginAgentHookTarget) => async () => ({
  [agent]: { state: 'found' as const, executablePath: `/usr/bin/${agent}` }
})

it('extracts distinct launch outcomes for OpenCode default writes, MiMo fallback, and Pi/OMP status vs titlebar', () => {
  const xdgConfig = join(homeDir, '.config')
  const openCodeOk = openCodeHookService.buildPtyEnvWithOutcome(
    'pty-1',
    undefined,
    join(xdgConfig, 'opencode')
  )
  expect(openCodeOk.env).toEqual({})
  expect(openCodeOk.outcome.state).toBe('installed')
  expect(
    openCodeOk.outcome.state === 'installed' && existsSync(openCodeOk.outcome.targetPath)
  ).toBe(true)

  const blockedConfig = join(homeDir, 'blocked-opencode-file')
  writeFileSync(blockedConfig, 'not-a-dir')
  const openCodeFail = openCodeHookService.buildPtyEnvWithOutcome('pty-2', undefined, blockedConfig)
  expect(openCodeFail.env).toEqual({})
  expect(openCodeFail.outcome.state).toBe('failed')

  const mimoOk = mimoCodeHookService.buildPtyEnvWithOutcome('pty-3')
  expect(mimoOk.env.MIMOCODE_CONFIG_DIR).toBeTruthy()
  expect(mimoOk.outcome.state).toBe('installed')

  const badMimoRoot = join(userDataDir, 'mimocode-hooks')
  rmSync(badMimoRoot, { recursive: true, force: true })
  writeFileSync(badMimoRoot, 'blocker')
  const mimoFail = mimoCodeHookService.buildPtyEnvWithOutcome('pty-4', '/custom/mimo')
  expect(mimoFail.env).toEqual({ MIMOCODE_CONFIG_DIR: '/custom/mimo' })
  expect(mimoFail.outcome.state).toBe('failed')

  const piDir = join(homeDir, 'pi-user-owned')
  mkdirSync(join(piDir, 'extensions'), { recursive: true })
  writeFileSync(join(piDir, 'extensions', 'orca-agent-status.ts'), '// user custom plugin\n')
  const piPartial = piTitlebarExtensionService.buildPtyEnvWithOutcome('pty-5', piDir, 'pi')
  expect(piPartial.outcome.state).toBe('partial')

  const ompDir = join(homeDir, 'omp-user-owned')
  mkdirSync(join(ompDir, 'extensions'), { recursive: true })
  writeFileSync(join(ompDir, 'extensions', 'orca-agent-status.ts'), '// user custom omp\n')
  const ompFallback = piTitlebarExtensionService.buildPtyEnvWithOutcome('pty-6', ompDir, 'omp')
  expect(ompFallback.outcome.state).toBe('installed')
  expect(ompFallback.outcome.state === 'installed' && ompFallback.outcome.fallbackUsed).toBe(true)
})

it('installs all six plugin families asynchronously without a PTY and respects missing CLIs and user-owned files', async () => {
  const xdgConfig = join(homeDir, '.config')
  const piDir = join(homeDir, 'pi-agent')
  const ompDir = join(homeDir, 'omp-agent')
  const primeDir = join(homeDir, 'prime-agent')
  const env: NodeJS.ProcessEnv = {
    HOME: homeDir,
    XDG_CONFIG_HOME: xdgConfig,
    PI_CODING_AGENT_DIR: piDir,
    ORCA_OMP_SOURCE_AGENT_DIR: ompDir,
    PRIME_AGENT_DIR: primeDir
  }

  for (const agent of ['opencode', 'opencode2', 'mimo-code', 'pi', 'omp', 'prime-agent'] as const) {
    const outcome = await installPluginAgentHookAsync(agent, v3CliSettings, {
      env,
      detectCliPresence: foundCli(agent)
    })
    expect(outcome.state).toBe('installed')
    expect(outcome.state === 'installed' && existsSync(outcome.targetPath)).toBe(true)
  }

  // OpenCode installs TUI companion and registers tui.json; MiMo never moves legacy auth.
  expect(
    existsSync(join(xdgConfig, 'opencode', 'plugins', 'orca-opencode-status-tui', 'tui.js'))
  ).toBe(true)
  expect(existsSync(join(xdgConfig, 'opencode', 'tui.json'))).toBe(true)
  expect(readFileSync(join(piDir, 'extensions', 'orca-agent-status.ts'), 'utf8')).toContain(
    ORCA_MANAGED_EXTENSION_MARKER
  )

  const legacyAuth = join(userDataDir, 'mimocode-hooks', 'shared', 'data', 'auth.json')
  mkdirSync(join(userDataDir, 'mimocode-hooks', 'shared', 'data'), { recursive: true })
  writeFileSync(legacyAuth, '{"token":"secret"}')
  const mimoOutcome = await installPluginAgentHookAsync('mimo-code', v3CliSettings, {
    env: { ...env, XDG_DATA_HOME: join(homeDir, '.local', 'share') },
    detectCliPresence: foundCli('mimo-code')
  })
  expect(mimoOutcome.state).toBe('installed')
  expect(existsSync(legacyAuth)).toBe(true)
  expect(existsSync(join(homeDir, '.local', 'share', 'mimocode', 'auth.json'))).toBe(false)

  // Missing CLI creates no config.
  const untouchedXdg = join(homeDir, 'untouched-xdg')
  const skipped = await installPluginAgentHookAsync('opencode', v3CliSettings, {
    env: { HOME: homeDir, XDG_CONFIG_HOME: untouchedXdg },
    detectCliPresence: async () => ({ opencode: { state: 'missing' } })
  })
  expect(skipped).toEqual({ agent: 'opencode', state: 'skipped', reason: 'cli_not_found' })
  expect(existsSync(untouchedXdg)).toBe(false)

  // Canonical dotfile symlink is followed without replacing the symlink itself.
  const dotfileDir = join(homeDir, 'dotfiles')
  mkdirSync(dotfileDir, { recursive: true })
  const dotfileTarget = join(dotfileDir, 'orca-opencode2-status.js')
  writeFileSync(dotfileTarget, '// old')
  const symlinkXdg = join(homeDir, 'symlink-xdg')
  mkdirSync(join(symlinkXdg, 'opencode', 'plugins'), { recursive: true })
  const linkPath = join(symlinkXdg, 'opencode', 'plugins', 'orca-opencode2-status.js')
  symlinkSync(dotfileTarget, linkPath)
  const symlinkOutcome = await installPluginAgentHookAsync('opencode2', v3CliSettings, {
    env: { HOME: homeDir, XDG_CONFIG_HOME: symlinkXdg },
    detectCliPresence: foundCli('opencode2')
  })
  expect(symlinkOutcome.state).toBe('installed')
  expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
  expect(readFileSync(dotfileTarget, 'utf8')).not.toBe('// old')

  // User-owned Pi extension is preserved and never overwritten; OMP falls back to userData.
  const userPiDir = join(homeDir, 'user-pi-preserve')
  mkdirSync(join(userPiDir, 'extensions'), { recursive: true })
  const userPiFile = join(userPiDir, 'extensions', 'orca-agent-status.ts')
  writeFileSync(userPiFile, '// keep my file\n')
  const piDenied = await installPluginAgentHookAsync('pi', v3CliSettings, {
    env: { HOME: homeDir, PI_CODING_AGENT_DIR: userPiDir },
    detectCliPresence: foundCli('pi')
  })
  expect(piDenied.state).toBe('failed')
  expect(readFileSync(userPiFile, 'utf8')).toBe('// keep my file\n')

  const userOmpDir = join(homeDir, 'user-omp-fallback')
  mkdirSync(join(userOmpDir, 'extensions'), { recursive: true })
  writeFileSync(join(userOmpDir, 'extensions', 'orca-agent-status.ts'), '// keep my omp\n')
  const ompFallback = await installPluginAgentHookAsync('omp', v3CliSettings, {
    env: { HOME: homeDir, ORCA_OMP_SOURCE_AGENT_DIR: userOmpDir },
    detectCliPresence: foundCli('omp')
  })
  expect(ompFallback.state).toBe('installed')
  expect(ompFallback.state === 'installed' && ompFallback.fallbackUsed).toBe(true)
})

it('serializes plugin writes against PTY wait and keeps main-loop heartbeat running while fs I/O is stalled', async () => {
  const order: string[] = []
  let releaseSerialized!: () => void
  const first = runSerializedPluginHookInstall(
    'opencode',
    () =>
      new Promise<void>((resolve) => {
        order.push('install-start')
        releaseSerialized = () => {
          order.push('install-end')
          resolve()
        }
      })
  )
  const launchWait = waitForPendingPluginHookInstalls(['opencode']).then(() => {
    order.push('pty-proceed')
  })
  await Promise.resolve()
  expect(order).toEqual(['install-start'])
  releaseSerialized()
  await Promise.all([first, launchWait])
  expect(order).toEqual(['install-start', 'install-end', 'pty-proceed'])

  // Stalled injected fs.writeFile must not block an independent main-loop heartbeat.
  let releaseWrite!: () => void
  let stalledOnce = false
  const writeEntered = Promise.withResolvers<void>()
  const stalledFs: AsyncPluginFs = {
    ...DEFAULT_ASYNC_PLUGIN_FS,
    writeFile: (async (...args: Parameters<AsyncPluginFs['writeFile']>) => {
      if (!stalledOnce) {
        stalledOnce = true
        writeEntered.resolve()
        await new Promise<void>((resolve) => {
          releaseWrite = resolve
        })
      }
      return DEFAULT_ASYNC_PLUGIN_FS.writeFile(...args)
    }) as AsyncPluginFs['writeFile']
  }

  let ticks = 0
  const heartbeat = setInterval(() => {
    ticks += 1
  }, 10)
  try {
    const installPromise = installPluginAgentHookAsync('opencode', v3CliSettings, {
      env: { HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, 'stalled-xdg') },
      fs: stalledFs,
      detectCliPresence: foundCli('opencode')
    })
    await writeEntered.promise
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(ticks).toBeGreaterThanOrEqual(3)
    releaseWrite()
    const outcome = await installPromise
    expect(outcome.state).toBe('installed')
  } finally {
    clearInterval(heartbeat)
  }

  // Verify openCode2HookService async custom overlay rejects missing source dir without touching disk.
  const missingOverlay = await openCode2HookService.installStatusFilesAsync({
    existingConfigDir: join(homeDir, 'does-not-exist'),
    defaultConfigDir: join(homeDir, 'unused-default')
  })
  expect(missingOverlay.state).toBe('failed')

  // Verify read-only directory failure reports failed cleanly.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const roDir = join(homeDir, 'ro-config')
    mkdirSync(roDir, { recursive: true })
    chmodSync(roDir, 0o555)
    try {
      const roFail = await openCodeHookService.installStatusFilesAsync({
        defaultConfigDir: roDir
      })
      expect(roFail.state).toBe('failed')
    } finally {
      chmodSync(roDir, 0o755)
    }
  }
})
