import { reconcileStartupManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-startup'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { getDefaultPiAgentDir } from '../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../shell-startup/shell-startup-env'
import { ptyHookSettings } from '../../agent-hooks/installation/agent-hook-host-settings'
import { refreshInstalledOpenCodeStatusPlugins } from '../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { buildPtyHostEnv } from './assembly'
import { existingOpenCodeOverlay } from './opencode-config'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS =
  'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR OPENCODE_DB OPENCODE_AUTH_CONTENT ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
    ' '
  )

describe('local plugin selection', () => {
  let root = ''
  let tempHome = ''
  let userData = ''
  let xdgConfigHome = ''
  let xdgDataHome = ''
  let piDir = ''
  let ompDir = ''
  let primeDir = ''

  function assertInsideRoot(targetPath: string | undefined): string {
    expect(targetPath).toBeTruthy()
    const [r, t] = [resolve(root), resolve(targetPath ?? '')]
    expect(t === r || t.startsWith(`${r}${sep}`)).toBe(true)
    return t
  }

  function writeFixture(filePath: string, content: string): string {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf8')
    return filePath
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-v3-'))
    ;[tempHome, userData, xdgConfigHome, xdgDataHome, piDir, ompDir, primeDir] =
      'home userData xdg-config xdg-data pi-agent omp-agent prime-agent'
        .split(' ')
        .map((segment) => join(root, segment))
    ;[tempHome, userData].forEach((dir) => mkdirSync(dir, { recursive: true }))

    for (const key of ISOLATED_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    Object.assign(process.env, {
      HOME: tempHome,
      USERPROFILE: tempHome,
      SHELL: '/bin/sh',
      XDG_CONFIG_HOME: xdgConfigHome,
      XDG_DATA_HOME: xdgDataHome,
      CODEX_HOME: join(root, 'codex-home'),
      CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
      PI_CODING_AGENT_DIR: piDir,
      ORCA_PI_SOURCE_AGENT_DIR: piDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir,
      PRIME_AGENT_CODING_AGENT_DIR: primeDir,
      ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
    })
    __resetShellStartupEnvCache()
    const noop = () => {}
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      getCliLauncherPath: () => join(root, 'orca'),
      onWillQuit: noop,
      exit: noop,
      getAppMetrics: () => []
    })
    ;[
      resolveOpenCodeConfigDirectory(),
      getDefaultPiAgentDir('pi', undefined),
      getDefaultPiAgentDir('omp', undefined),
      getDefaultPiAgentDir('prime-agent', undefined)
    ].forEach((dir) => assertInsideRoot(dir))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    __resetShellStartupEnvCache()
    if (root && resolve(root).startsWith(`${resolve(tmpdir())}${sep}`)) {
      rmSync(root, { recursive: true, force: true })
    }
    root = ''
  })

  function selected(...selectedHookIds: AgentHookWriteTarget[]): GlobalSettings {
    return {
      ...getDefaultSettings(tempHome),
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
    }
  }

  function launch(
    settings: GlobalSettings,
    opts: Partial<BuildPtyHostEnvOptions>,
    env: Record<string, string> = {}
  ) {
    return buildPtyHostEnv(
      'plugin-test',
      { HOME: tempHome, ...env },
      {
        isPackaged: false,
        userDataPath: userData,
        selectedCodexHomePath: null,
        ...ptyHookSettings(() => settings, opts.isWsl === true, opts.launchAgent).options(),
        ...opts
      }
    )
  }

  const pluginAgents = ['opencode', 'opencode2', 'pi', 'omp'] as const
  const plugin = (dir: string, agent = 'opencode') =>
    join(dir, 'plugins', `orca-${agent}-status.js`)

  it('installs only the launched agent’s status files and retains fresh OMP config', () => {
    const status = (dir: string) => existsSync(join(dir, 'extensions', 'orca-agent-status.ts'))
    for (const dir of [piDir, ompDir, primeDir]) {
      mkdirSync(dir)
    }
    const bare = launch(selected('pi'), {})
    expect([status(piDir), status(ompDir)]).toEqual([false, false])
    expect(bare.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    launch(selected('pi'), { launchAgent: 'pi', launchCommand: 'pi' })
    expect([status(piDir), status(ompDir)]).toEqual([true, false])
    const omp = launch(selected('pi'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-prefill.ts'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-titlebar-spinner.ts'))).toBe(false)
    assertInsideRoot(omp.ORCA_OMP_FRESH_CONFIG)
    let settings = selected('pi')
    const pending = ptyHookSettings(() => settings, false, 'omp')
    settings = selected('omp')
    launch(settings, { launchAgent: 'omp', launchCommand: 'omp', ...pending.options() })
    expect(status(ompDir)).toBe(false)
    launch(settings, { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(true)
    launch(selected('pi'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(false)
    launch(selected('prime-agent'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(true)
  })

  it('keeps OMP out of Pi’s auto-loaded extensions when both homes resolve to the same path', () => {
    const settings = selected('pi', 'omp')
    const shared = { ORCA_OMP_SOURCE_AGENT_DIR: `${piDir}${sep}.` }
    const status = join(piDir, 'extensions', 'orca-agent-status.ts')
    const omp = () => launch(settings, { launchAgent: 'omp' }, shared).ORCA_OMP_STATUS_EXTENSION
    const fallback = assertInsideRoot(omp())
    expect(existsSync(fallback)).toBe(true)
    expect(existsSync(status)).toBe(false)
    launch(settings, { launchAgent: 'pi' })
    const pi = readFileSync(status, 'utf8')
    expect(omp()).toBe(fallback)
    expect(readFileSync(status, 'utf8')).toBe(pi)
  })

  it('leaves a custom OpenCode folder alone through startup and unrelated launches', async () => {
    const settings = selected('opencode', 'omp', 'pi')
    const source = join(root, 'custom')
    const config = writeFixture(join(source, 'tui.jsonc'), '{"theme":"light"}')
    const saved = writeFixture(
      join(source, '.orca-opencode-overlay-manifest.json'),
      '{"user":"mine"}'
    )
    const env = { OPENCODE_CONFIG_DIR: source }
    const shell = launch(settings, {}, env)
    expect(shell.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
    await reconcileStartupManagedAgentHooks({
      getSettings: () => settings,
      isQuitting: () => false
    })
    launch(settings, { launchAgent: 'pi' }, env)
    expect(existsSync(plugin(source))).toBe(false)
    const opened = launch(settings, { launchAgent: 'opencode' }, env)
    const overlay = assertInsideRoot(opened.ORCA_OPENCODE_CONFIG_DIR)
    expect(existsSync(plugin(overlay))).toBe(true)
    const edited = '{\n // my theme\n "theme":"dark", "plugin":["./mine.js"]\n}'
    writeFileSync(config, edited)
    writeFixture(join(source, 'plugins', 'new.js'), 'personal')
    expect((await existingOpenCodeOverlay(env, (agent) => agent === 'opencode'))?.dir).toBe(overlay)
    expect(readFileSync(config, 'utf8')).toBe(edited)
    const copy = readFileSync(join(overlay, 'tui.jsonc'), 'utf8')
    expect(copy).toContain('"dark"')
    expect(copy).toContain('orca-opencode-status-tui/tui.js')
    expect(readFileSync(join(overlay, 'plugins', 'new.js'), 'utf8')).toBe('personal')
    expect(readFileSync(saved, 'utf8')).toBe('{"user":"mine"}')
  })

  it('preserves a personal plugin when an overlay TUI directory becomes a link or junction', async () => {
    const settings = selected('opencode2')
    const source = join(root, 'source')
    mkdirSync(source)
    const open = () =>
      launch(settings, { launchAgent: 'opencode2' }, { OPENCODE_CONFIG_DIR: source })
    const dir = assertInsideRoot(open().ORCA_OPENCODE_CONFIG_DIR)
    const tui = join(dir, 'plugins', 'orca-opencode2-status-tui')
    const old = 'const ORCA_STATUS_AGENT = "opencode2"; // ORCA_AGENT_HOOK_ENDPOINT'
    writeFixture(plugin(dir, 'opencode2'), old)
    const personal = writeFixture(join(root, 'personal', 'tui.js'), old)
    rmSync(tui, { recursive: true })
    symlinkSync(dirname(personal), tui, process.platform === 'win32' ? 'junction' : 'dir')
    await refreshInstalledOpenCodeStatusPlugins(settings)
    expect(open().OPENCODE_CONFIG_DIR).toBe(source)
    expect(readFileSync(personal, 'utf8')).toBe(old)
  })

  it.each(['user', 'older'] as const)(
    'protects %s plugin destinations at launch and refresh',
    async (owner) => {
      const config = resolveOpenCodeConfigDirectory()
      const settings = selected(...pluginAgents)
      const old = owner === 'older'
      const seed = (file: string, marker: string) =>
        writeFixture(file, old ? `// older ${marker}` : 'mine')
      const files = [piDir, ompDir].map((dir) =>
        seed(join(dir, 'extensions', 'orca-agent-status.ts'), '@orca-managed-pi-extension')
      )
      const source = join(root, 'source')
      mkdirSync(source)
      for (const agent of ['opencode', 'opencode2'] as const) {
        const overlay = { OPENCODE_CONFIG_DIR: source }
        const copy = launch(settings, { launchAgent: agent }, overlay).ORCA_OPENCODE_CONFIG_DIR
        expect(copy).not.toBe(source)
        for (const dir of [config, assertInsideRoot(copy)]) {
          files.push(seed(plugin(dir, agent), 'ORCA_AGENT_HOOK_PORT'))
          files.push(
            seed(join(dir, 'plugins', `orca-${agent}-status-tui`, 'tui.js'), 'ORCA_AGENT_HOOK_PORT')
          )
        }
        launch(settings, { launchAgent: agent })
        launch(settings, { launchAgent: agent }, overlay)
      }
      launch(settings, { launchAgent: 'pi' })
      const env = launch(settings, { launchAgent: 'omp' })
      if (!old) {
        const fallback = assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION)
        expect(fallback).not.toBe(files[1])
        expect(readFileSync(fallback, 'utf8')).toContain('@orca-managed-pi-extension')
      }
      const verify = () => {
        for (const file of files) {
          const contents = readFileSync(file, 'utf8')
          if (old) {
            expect(contents).not.toContain('// older')
          } else {
            expect(contents).toBe('mine')
          }
        }
      }
      verify()
      await refreshInstalledOpenCodeStatusPlugins(settings)
      verify()
    }
  )
})
