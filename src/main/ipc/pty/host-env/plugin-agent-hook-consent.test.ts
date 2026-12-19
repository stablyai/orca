import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  agentHookInstallPermission,
  type AgentHookConsentGlobalSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { resolveOpenCodeConfigDirectory } from '../../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { changeBotToolEntries } from '../../../bots/bot-tools-file'
import { mcpHostListFolder } from '../../../mcp-servers/mcp-host-list-folder'
import { PI_TERMINAL_MCP_SERVERS_ENV } from '../../../mcp-servers/terminal/terminal-mcp-pi-adapter'
import { withSpawnTerminalMcpServers } from '../../../mcp-servers/terminal/terminal-mcp-spawn-step'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { getDefaultPiAgentDir } from '../../../pi/managed-extensions/titlebar-extension-service'
import { __resetShellStartupEnvCache } from '../../../pty/shell-startup/shell-startup-env'
import { buildPtyHostEnv } from './assembly'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS: readonly string[] = [
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'SHELL',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'ORCA_PI_CODING_AGENT_DIR',
  'ORCA_OMP_SOURCE_AGENT_DIR',
  'ORCA_OMP_CODING_AGENT_DIR',
  'ORCA_OMP_STATUS_EXTENSION',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'ORCA_PRIME_AGENT_SOURCE_AGENT_DIR',
  'ORCA_PRIME_AGENT_STATUS_EXTENSION',
  'PI_CONFIG_DIR'
]

describe('plugin agent hook consent enforcement', () => {
  let root = ''
  let tempHome = ''
  let userData = ''
  let xdgConfigHome = ''
  let piDir = ''
  let ompDir = ''
  let primeDir = ''
  const prevEnv = new Map<string, string | undefined>()

  function assertInsideRoot(targetPath: string | undefined): string {
    expect(targetPath).toBeTruthy()
    const resolvedRoot = resolve(root)
    const resolvedTarget = resolve(targetPath ?? '')
    expect(
      resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${sep}`)
    ).toBe(true)
    return resolvedTarget
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-consent-'))
    tempHome = join(root, 'home')
    userData = join(root, 'userData')
    xdgConfigHome = join(root, 'xdg-config')
    piDir = join(root, 'pi-agent')
    ompDir = join(root, 'omp-agent')
    primeDir = join(root, 'prime-agent')
    mkdirSync(tempHome, { recursive: true })
    mkdirSync(userData, { recursive: true })

    prevEnv.clear()
    for (const key of ISOLATED_ENV_KEYS) {
      prevEnv.set(key, process.env[key])
      delete process.env[key]
    }
    process.env.HOME = tempHome
    process.env.USERPROFILE = tempHome
    process.env.SHELL = '/bin/sh'
    process.env.XDG_CONFIG_HOME = xdgConfigHome
    process.env.CODEX_HOME = join(root, 'codex-home')
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config')
    process.env.PI_CODING_AGENT_DIR = piDir
    process.env.ORCA_PI_SOURCE_AGENT_DIR = piDir
    process.env.ORCA_OMP_SOURCE_AGENT_DIR = ompDir
    process.env.PRIME_AGENT_CODING_AGENT_DIR = primeDir
    process.env.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR = primeDir
    __resetShellStartupEnvCache()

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

    assertInsideRoot(resolveOpenCodeConfigDirectory())
    assertInsideRoot(getDefaultPiAgentDir('pi', undefined))
    assertInsideRoot(getDefaultPiAgentDir('omp', undefined))
    assertInsideRoot(getDefaultPiAgentDir('prime-agent', undefined))
  })

  afterEach(() => {
    for (const [key, value] of prevEnv) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    prevEnv.clear()
    __resetShellStartupEnvCache()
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

  it('enforces live consent for OpenCode, Pi, OMP, Prime, preserves userData overlays, and rechecks Pi MCP after probe', async () => {
    let currentSettings: AgentHookConsentGlobalSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: {
        opencode: 'granted',
        pi: 'granted',
        omp: 'granted',
        'prime-agent': 'granted'
      }
    }
    const readPermission = agentHookInstallPermission(() => currentSettings, true)

    // Revoking before synchronous assembly must take effect immediately (no stale snapshot).
    currentSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }

    // Denied OpenCode canonical launch writes nothing into XDG opencode config.
    const deniedOcEnv: Record<string, string> = { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode-denied',
      deniedOcEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)
    expect(deniedOcEnv.ORCA_OPENCODE_AGENT).toBeUndefined()

    // Denied OpenCode with a custom OPENCODE_CONFIG_DIR still uses Orca's userData overlay.
    const customOcDir = join(root, 'custom-opencode')
    mkdirSync(customOcDir, { recursive: true })
    const customOcEnv: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir
    }
    buildPtyHostEnv(
      'pty-opencode-custom-overlay',
      customOcEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(customOcEnv.ORCA_OPENCODE_AGENT).toBe('opencode')
    const createdOverlayDir = assertInsideRoot(customOcEnv.OPENCODE_CONFIG_DIR)
    expect(createdOverlayDir.startsWith(`${resolve(userData)}${sep}`)).toBe(true)
    expect(existsSync(join(createdOverlayDir, 'plugins', 'orca-opencode-status.js'))).toBe(true)
    expect(existsSync(join(customOcDir, 'plugins'))).toBe(false)
    expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)

    // Denied startup refresh leaves canonical plugin intact while refreshing legacy shared & userData overlays.
    const canonicalPluginsDir = join(xdgConfigHome, 'opencode', 'plugins')
    const canonicalPluginPath = join(canonicalPluginsDir, 'orca-opencode-status.js')
    const legacyPluginPath = join(
      userData,
      'opencode-hooks',
      'shared',
      'plugins',
      'orca-opencode-status.js'
    )
    const overlayPluginPath = join(createdOverlayDir, 'plugins', 'orca-opencode-status.js')
    const sentinel = '// sentinel-stale-plugin\n'
    mkdirSync(canonicalPluginsDir, { recursive: true })
    mkdirSync(join(userData, 'opencode-hooks', 'shared', 'plugins'), { recursive: true })
    writeFileSync(canonicalPluginPath, sentinel, 'utf8')
    writeFileSync(legacyPluginPath, sentinel, 'utf8')
    writeFileSync(overlayPluginPath, sentinel, 'utf8')
    refreshInstalledOpenCodeStatusPlugins(currentSettings, true)
    expect(readFileSync(canonicalPluginPath, 'utf8')).toBe(sentinel)
    expect(readFileSync(legacyPluginPath, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(overlayPluginPath, 'utf8')).not.toBe(sentinel)

    // Granting opencode updates canonical opencode while opencode2 stays denied.
    currentSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { opencode: 'granted' }
    }
    const grantedOcEnv: Record<string, string> = { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode-granted',
      grantedOcEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(grantedOcEnv.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(readFileSync(canonicalPluginPath, 'utf8')).not.toBe(sentinel)

    const deniedOc2Env: Record<string, string> = { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome }
    buildPtyHostEnv(
      'pty-opencode2-denied',
      deniedOc2Env,
      baseOpts({ launchAgent: 'opencode2', launchCommand: 'opencode2' }),
      readPermission
    )
    expect(deniedOc2Env.ORCA_OPENCODE_AGENT).toBeUndefined()
    expect(existsSync(join(canonicalPluginsDir, 'orca-opencode2-status.js'))).toBe(false)

    // Denied Pi (native + WSL host side), OMP (keeps fresh config), and Prime write nothing into agent folders.
    buildPtyHostEnv(
      'pty-pi-denied',
      { HOME: tempHome, PI_CODING_AGENT_DIR: piDir, ORCA_PI_SOURCE_AGENT_DIR: piDir },
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi' }),
      readPermission
    )
    buildPtyHostEnv(
      'pty-pi-wsl-denied',
      { HOME: tempHome, PI_CODING_AGENT_DIR: piDir, ORCA_PI_SOURCE_AGENT_DIR: piDir },
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi', isWsl: true }),
      readPermission
    )
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)

    const ompDeniedEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: ompDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir
    }
    buildPtyHostEnv(
      'pty-omp-denied',
      ompDeniedEnv,
      baseOpts({ launchAgent: 'omp', launchCommand: 'omp' }),
      readPermission
    )
    expect(existsSync(join(ompDir, 'extensions'))).toBe(false)
    expect(
      assertInsideRoot(ompDeniedEnv.ORCA_OMP_FRESH_CONFIG).startsWith(`${resolve(userData)}${sep}`)
    ).toBe(true)

    buildPtyHostEnv(
      'pty-prime-denied',
      {
        HOME: tempHome,
        PRIME_AGENT_CODING_AGENT_DIR: primeDir,
        ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
      },
      baseOpts({ launchAgent: 'prime-agent', launchCommand: 'prime-agent' }),
      readPermission
    )
    expect(existsSync(join(primeDir, 'extensions'))).toBe(false)

    // Granting Pi, OMP, and Prime writes managed extensions under each isolated agent directory.
    currentSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { pi: 'granted', omp: 'granted', 'prime-agent': 'granted' }
    }
    const piGrantedEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: piDir,
      ORCA_PI_SOURCE_AGENT_DIR: piDir
    }
    buildPtyHostEnv(
      'pty-pi-granted',
      piGrantedEnv,
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi' }),
      readPermission
    )
    assertInsideRoot(piGrantedEnv.ORCA_PI_SOURCE_AGENT_DIR)
    expect(existsSync(join(piDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)

    const ompGrantedEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: ompDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir
    }
    buildPtyHostEnv(
      'pty-omp-granted',
      ompGrantedEnv,
      baseOpts({ launchAgent: 'omp', launchCommand: 'omp' }),
      readPermission
    )
    assertInsideRoot(ompGrantedEnv.ORCA_OMP_SOURCE_AGENT_DIR)
    expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)

    const primeGrantedEnv: Record<string, string> = {
      HOME: tempHome,
      PRIME_AGENT_CODING_AGENT_DIR: primeDir,
      ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
    }
    buildPtyHostEnv(
      'pty-prime-granted',
      primeGrantedEnv,
      baseOpts({ launchAgent: 'prime-agent', launchCommand: 'prime-agent' }),
      readPermission
    )
    assertInsideRoot(primeGrantedEnv.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR)
    expect(existsSync(join(primeDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)

    // Pi terminal MCP: start granted, decline while the CLI version probe is in flight; must use launch file.
    const piMcpDir = join(root, 'pi-mcp-agent')
    await changeBotToolEntries(mcpHostListFolder(), () => [
      {
        server: { name: 'plain', url: 'https://plain.example.test/mcp' },
        extras: { id: 'id-plain-001' }
      }
    ])
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    let probeRevokedInFlight = false
    const probeGate = createServer((socket) => {
      probeRevokedInFlight = true
      currentSettings = {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookConsent: { pi: 'declined' }
      }
      socket.end()
    })
    let probePort = 0
    await new Promise<void>((resolveListen) => {
      probeGate.listen(0, '127.0.0.1', () => {
        const addr = probeGate.address()
        probePort = typeof addr === 'object' && addr ? addr.port : 0
        resolveListen()
      })
    })
    try {
      const probeScript = join(root, 'fake-pi.cjs')
      writeFileSync(
        probeScript,
        `const net=require('node:net');const s=net.connect(${probePort},'127.0.0.1');s.on('end',()=>{console.log('1.0.0');process.exit(0)});\n`,
        'utf8'
      )
      const fakePi = join(binDir, process.platform === 'win32' ? 'pi.cmd' : 'pi')
      writeFileSync(
        fakePi,
        process.platform === 'win32'
          ? `@"${process.execPath}" "${probeScript}"\r\n`
          : `#!/bin/sh\nexec "${process.execPath}" "${probeScript}"\n`,
        'utf8'
      )
      if (process.platform !== 'win32') {
        chmodSync(fakePi, 0o755)
      }
      currentSettings = {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookConsent: { pi: 'granted' }
      }
      const mcpEnv: Record<string, string> = {
        HOME: tempHome,
        PATH: binDir,
        PI_CODING_AGENT_DIR: piMcpDir,
        ORCA_PI_SOURCE_AGENT_DIR: piMcpDir
      }
      const mcpResult = await withSpawnTerminalMcpServers(
        {
          args: {},
          envToDelete: [],
          cwd: root,
          preAdoptedStablePane: false,
          launchCommand: 'pi',
          codexRuntime: 'host',
          expectedWslDistro: null,
          selectedCodexHomePath: null
        },
        {
          launchAgent: 'pi',
          command: 'pi',
          env: mcpEnv,
          shell: process.platform === 'win32' ? 'cmd' : 'posix',
          connectionId: undefined,
          getSettings: () => currentSettings,
          consentActive: true
        }
      )
      expect(probeRevokedInFlight).toBe(true)
      expect(mcpResult.command).toContain('--extension')
      expect(mcpResult.command).toContain(assertInsideRoot(join(userData, 'mcp-terminal-launch')))
      expect(mcpEnv[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
      expect(existsSync(join(assertInsideRoot(piMcpDir), 'extensions'))).toBe(false)
    } finally {
      probeGate.close()
    }
  })
})
