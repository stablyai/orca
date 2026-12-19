import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import {
  pi as piTerminalMcpAdapter,
  PI_TERMINAL_MCP_SERVERS_ENV
} from '../../../mcp-servers/terminal/terminal-mcp-pi-adapter'
import { buildPtyHostEnv } from './assembly'
import type { BuildPtyHostEnvOptions } from './types'

describe('plugin agent hook consent enforcement', () => {
  let root = ''
  let userData = ''
  let prevXdgConfigHome: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-consent-'))
    userData = join(root, 'userData')
    mkdirSync(userData, { recursive: true })
    prevXdgConfigHome = process.env.XDG_CONFIG_HOME
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      getCliLauncherPath: () => join(root, 'orca'),
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
  })

  afterEach(() => {
    if (prevXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME
    } else {
      process.env.XDG_CONFIG_HOME = prevXdgConfigHome
    }
    const resolvedTmp = resolve(tmpdir())
    const resolvedRoot = resolve(root)
    if (root && resolvedRoot.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(root, { recursive: true, force: true })
    }
    root = ''
  })

  function baseOpts(overrides: Partial<BuildPtyHostEnvOptions> = {}): BuildPtyHostEnvOptions {
    return {
      isPackaged: false,
      userDataPath: userData,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: true,
      ...overrides
    }
  }

  it('skips OpenCode config-dir writes on PTY launch and startup refresh until granted per version', () => {
    const xdgConfigHome = join(root, 'xdg-config')
    process.env.XDG_CONFIG_HOME = xdgConfigHome
    const deniedSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }

    const deniedEnv: Record<string, string> = { XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode-denied',
      deniedEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      deniedSettings,
      true
    )
    expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)
    expect(deniedEnv.ORCA_OPENCODE_AGENT).toBeUndefined()

    // Startup refresh must not rewrite or remove an existing plugin while denied.
    const pluginsDir = join(xdgConfigHome, 'opencode', 'plugins')
    const pluginPath = join(pluginsDir, 'orca-opencode-status.js')
    const sentinel = '// sentinel-existing-plugin\n'
    mkdirSync(pluginsDir, { recursive: true })
    writeFileSync(pluginPath, sentinel, 'utf8')
    refreshInstalledOpenCodeStatusPlugins(deniedSettings, true)
    expect(readFileSync(pluginPath, 'utf8')).toBe(sentinel)

    // Granting opencode allows opencode writes while opencode2 stays denied.
    const opencodeOnly = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { opencode: 'granted' as const }
    }
    const allowedEnv: Record<string, string> = { XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode-granted',
      allowedEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      opencodeOnly,
      true
    )
    expect(allowedEnv.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(readFileSync(pluginPath, 'utf8')).not.toBe(sentinel)

    const oc2Env: Record<string, string> = { XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode2-denied',
      oc2Env,
      baseOpts({ launchAgent: 'opencode2', launchCommand: 'opencode2' }),
      opencodeOnly,
      true
    )
    expect(oc2Env.ORCA_OPENCODE_AGENT).toBeUndefined()
    expect(existsSync(join(pluginsDir, 'orca-opencode2-status.js'))).toBe(false)
  })

  it('skips Pi, OMP and Prime extension writes when denied (including WSL host side) and uses Pi MCP launch file', async () => {
    const piDir = join(root, 'pi-agent')
    const ompDir = join(root, 'omp-agent')
    const primeDir = join(root, 'prime-agent')
    const deniedSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }

    const piNativeEnv: Record<string, string> = { PI_CODING_AGENT_DIR: piDir }
    buildPtyHostEnv(
      'pty-pi-denied',
      piNativeEnv,
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi' }),
      deniedSettings,
      true
    )
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)

    const piWslEnv: Record<string, string> = { PI_CODING_AGENT_DIR: piDir }
    buildPtyHostEnv(
      'pty-pi-wsl-denied',
      piWslEnv,
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi', isWsl: true }),
      deniedSettings,
      true
    )
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)

    const ompEnv: Record<string, string> = { PI_CODING_AGENT_DIR: ompDir }
    buildPtyHostEnv(
      'pty-omp-denied',
      ompEnv,
      baseOpts({ launchAgent: 'omp', launchCommand: 'omp' }),
      deniedSettings,
      true
    )
    expect(existsSync(join(ompDir, 'extensions'))).toBe(false)
    expect(ompEnv.ORCA_OMP_FRESH_CONFIG).toBeTruthy()

    const primeEnv: Record<string, string> = { PRIME_AGENT_CODING_AGENT_DIR: primeDir }
    buildPtyHostEnv(
      'pty-prime-denied',
      primeEnv,
      baseOpts({ launchAgent: 'prime-agent', launchCommand: 'prime-agent' }),
      deniedSettings,
      true
    )
    expect(existsSync(join(primeDir, 'extensions'))).toBe(false)

    // Denied Pi terminal MCP delivers via a userData launch file instead of writing into the Pi agent folder.
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const fakePi = join(binDir, process.platform === 'win32' ? 'pi.cmd' : 'pi')
    writeFileSync(
      fakePi,
      process.platform === 'win32' ? '@echo 1.0.0\r\n' : '#!/bin/sh\necho 1.0.0\n',
      'utf8'
    )
    if (process.platform !== 'win32') {
      chmodSync(fakePi, 0o755)
    }
    const delivery = await piTerminalMcpAdapter.deliver(
      {
        servers: [{ name: 'plain', url: 'https://plain.example.test/mcp' }],
        token: null,
        command: 'pi',
        shell: 'posix',
        env: { PATH: binDir, PI_CODING_AGENT_DIR: piDir },
        cwd: root,
        allowPiExtensionInstall: false
      },
      'pi'
    )
    expect(delivery.delivered).toBe(true)
    if (delivery.delivered) {
      expect(delivery.command).toContain('--extension')
      expect(delivery.command).toContain(join(userData, 'mcp-terminal-launch'))
      expect(delivery.env?.[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
    }
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)

    // Granting pi allows PTY managed extension installation.
    const piGrantedEnv: Record<string, string> = { PI_CODING_AGENT_DIR: piDir }
    buildPtyHostEnv(
      'pty-pi-granted',
      piGrantedEnv,
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi' }),
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent: { pi: 'granted' } },
      true
    )
    expect(existsSync(join(piDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)
  })
})
