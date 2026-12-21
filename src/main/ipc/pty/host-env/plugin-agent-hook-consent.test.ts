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
  isAgentHookWriteAllowed,
  type AgentHookWriteSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveOpenCodeConfigDirectory } from '../../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { OPENCODE_STARTUP_PROMPT_NONCE_ENV } from '../../../../shared/agent-launch/startup/opencode-startup-prompt'
import { OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY } from '../../../../shared/agent-launch/plugins/opencode/opencode-startup-prompt-install'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { detectBareShellPluginAgentsOnPath } from '../../../agent-hooks/installation/bare-shell-plugin-agent-presence'
import { awaitExplicitAgentPluginGuestReadiness } from '../../../agent-hooks/wsl-relay/wsl-agent-plugin-readiness'
import { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import { changeBotToolEntries } from '../../../bots/bot-tools-file'
import { mcpHostListFolder } from '../../../mcp-servers/mcp-host-list-folder'
import { PI_TERMINAL_MCP_SERVERS_ENV } from '../../../mcp-servers/terminal/terminal-mcp-pi-adapter'
import { withSpawnTerminalMcpServers } from '../../../mcp-servers/terminal/terminal-mcp-spawn-step'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import { getDefaultPiAgentDir } from '../../../pi/managed-extensions/titlebar-extension-service'
import { installPiRpcManagedExtensions } from '../../../pi/rpc/launch/rpc-managed-extensions'
import { __resetShellStartupEnvCache } from '../../../pty/shell-startup/shell-startup-env'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import { buildPtyHostEnv } from './assembly'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS: readonly string[] = [
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'SHELL',
  'PATH',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_AGENT',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'ORCA_OPENCODE_PLUGIN_API',
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  'MIMOCODE_HOME',
  'MIMOCODE_CONFIG_DIR',
  'ORCA_MIMOCODE_HOME',
  'ORCA_MIMOCODE_SOURCE_HOME',
  'ORCA_MIMOCODE_CONFIG_DIR',
  'ORCA_MIMOCODE_SOURCE_CONFIG_DIR',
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

class FakeWslHookRelayManager extends WslHookRelayManager {
  constructor(
    private readonly config: {
      opencodeAgent?: 'opencode' | 'opencode2'
      opencodeOverlay?: string
      guestPiDir?: string | null
      guestOmpExtension?: string | null
      claudeAgentView?: { pluginDir: string; configDir: string } | null
    }
  ) {
    super({
      platform: () => 'linux',
      bridgePtyPresence: { count: () => 0, onChange: () => () => {} }
    })
  }

  override async ensureForDistro(): Promise<void> {}
  override getGuestEndpointFilePath(): string | null {
    return '/home/wsl-user/.orca/hook-endpoint'
  }
  override getOpenCodeOverlayDir(
    _distro: string | null,
    agent: 'opencode' | 'opencode2' = 'opencode'
  ): string | null {
    return agent === this.config.opencodeAgent ? (this.config.opencodeOverlay ?? null) : null
  }
  override getGuestAgentPath(_distro: string | null, kind: 'pi' | 'omp'): string | null {
    return kind === 'pi'
      ? (this.config.guestPiDir ?? null)
      : (this.config.guestOmpExtension ?? null)
  }
  override getClaudeAgentView(): { pluginDir: string; configDir: string } | null {
    return this.config.claudeAgentView ?? null
  }
}

describe('plugin agent hook v3 write gating and WSL boundaries', () => {
  let root = ''
  let tempHome = ''
  let userData = ''
  let xdgConfigHome = ''
  let xdgDataHome = ''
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

  function makeExecutable(dir: string, name: string, scriptBody: string): string {
    const file = join(dir, process.platform === 'win32' ? `${name}.cmd` : name)
    writeFileSync(
      file,
      process.platform === 'win32'
        ? `@echo off\r\n${scriptBody}\r\n`
        : `#!/bin/sh\n${scriptBody}\n`,
      'utf8'
    )
    if (process.platform !== 'win32') {
      chmodSync(file, 0o755)
    }
    return file
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-v3-'))
    tempHome = join(root, 'home')
    userData = join(root, 'userData')
    xdgConfigHome = join(root, 'xdg-config')
    xdgDataHome = join(root, 'xdg-data')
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

  const baseOpts = (overrides: Partial<BuildPtyHostEnvOptions> = {}): BuildPtyHostEnvOptions => ({
    isPackaged: false,
    userDataPath: userData,
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: true,
    ...overrides
  })

  it('enforces the v3 write predicate across OpenCode 1/2, MiMo Code, Pi/OMP/Prime, RPC, and mid-probe Pi MCP while preserving non-hook behavior', async () => {
    const waiting: AgentHookWriteSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentDefaultSurface: 'terminal'
    }
    const chatDefault: AgentHookWriteSettings = {
      agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
      agentDefaultSurface: 'chat'
    }
    const terminalChatOverrides: AgentHookWriteSettings = {
      agentHookAdmission: { version: 3, phase: 'settled' },
      agentDefaultSurface: 'terminal',
      nativeChatProviders: {
        opencode: true,
        opencode2: true,
        'mimo-code': true,
        pi: true,
        omp: true
      }
    }
    let currentSettings: AgentHookWriteSettings = waiting
    const readPermission = (agent: string): boolean =>
      isAgentHookWriteAllowed(currentSettings, agent)

    const sentinel = '// sentinel-stale-plugin\n'
    const customOcDir = join(root, 'custom-opencode')
    mkdirSync(customOcDir, { recursive: true })

    const variants = [
      {
        agent: 'opencode' as const,
        pluginFile: 'orca-opencode-status.js',
        legacyDir: 'opencode-hooks',
        overlayRoot: 'opencode-config-overlays'
      },
      {
        agent: 'opencode2' as const,
        pluginFile: 'orca-opencode2-status.js',
        legacyDir: 'opencode2-hooks',
        overlayRoot: 'opencode2-config-overlays'
      }
    ]
    for (const v of variants) {
      const legacyPluginsDir = join(userData, v.legacyDir, 'shared', 'plugins')
      mkdirSync(legacyPluginsDir, { recursive: true })
      writeFileSync(join(legacyPluginsDir, v.pluginFile), sentinel, 'utf8')
    }

    // 1. OpenCode & OpenCode 2: waiting/Chat block canonical, custom, and legacy writes while keeping env restoration and WSL guest parity.
    for (const [index, denied] of [waiting, chatDefault, terminalChatOverrides].entries()) {
      currentSettings = denied
      for (const v of variants) {
        const canonicalEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome
        }
        buildPtyHostEnv(
          `pty-${v.agent}-denied-canonical-${index}`,
          canonicalEnv,
          baseOpts({ launchAgent: v.agent, launchCommand: v.agent }),
          readPermission
        )
        expect(canonicalEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
        expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)

        const staleOverlayDir = join(userData, v.overlayRoot, 'inherited-overlay')
        const inheritedEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome,
          OPENCODE_CONFIG_DIR: staleOverlayDir,
          ORCA_OPENCODE_CONFIG_DIR: staleOverlayDir,
          ORCA_OPENCODE_SOURCE_CONFIG_DIR: customOcDir,
          ORCA_OPENCODE_AGENT: v.agent
        }
        buildPtyHostEnv(
          `pty-${v.agent}-denied-restore-${index}`,
          inheritedEnv,
          baseOpts({ launchAgent: v.agent, launchCommand: v.agent }),
          readPermission
        )
        expect(inheritedEnv.OPENCODE_CONFIG_DIR).toBe(customOcDir)
        expect(inheritedEnv.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
        expect(inheritedEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBeUndefined()
        expect(inheritedEnv.ORCA_OPENCODE_AGENT).toBeUndefined()

        const guestOverlayPath = `/home/wsl-user/.orca/${v.agent}-guest-overlay`
        const wslEnv: Record<string, string> = { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome }
        buildPtyHostEnv(
          `pty-${v.agent}-wsl-guest-${index}`,
          wslEnv,
          baseOpts({
            launchAgent: v.agent,
            launchCommand: v.agent,
            isWsl: true,
            wslDistro: 'Ubuntu',
            wslHookRelay: new FakeWslHookRelayManager({
              opencodeAgent: v.agent,
              opencodeOverlay: guestOverlayPath
            })
          }),
          readPermission
        )
        expect(wslEnv.ORCA_OPENCODE_AGENT).toBe(v.agent)
        expect(wslEnv.OPENCODE_CONFIG_DIR).toBe(guestOverlayPath)
        expect(
          readFileSync(join(userData, v.legacyDir, 'shared', 'plugins', v.pluginFile), 'utf8')
        ).toBe(sentinel)
        expect(existsSync(join(userData, v.overlayRoot))).toBe(false)
      }
    }

    // Independent OpenCode startup prompt installs its own overlay even when status hooks are denied.
    currentSettings = chatDefault
    const startupPromptEnv: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir,
      ORCA_OPENCODE_PLUGIN_API: 'v2',
      [OPENCODE_STARTUP_PROMPT_NONCE_ENV]: 'nonce-startup-prompt-1'
    }
    buildPtyHostEnv(
      'pty-opencode-denied-startup-prompt',
      startupPromptEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(startupPromptEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
    const promptOverlayDir = assertInsideRoot(startupPromptEnv.OPENCODE_CONFIG_DIR)
    expect(
      existsSync(
        join(promptOverlayDir, 'plugins', OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY, 'tui.js')
      )
    ).toBe(true)
    expect(existsSync(join(promptOverlayDir, 'plugins', 'orca-opencode-status.js'))).toBe(false)

    // Startup refresh gates OpenCode 1 and OpenCode 2 independently; old v2 records follow main.
    const canonicalPluginsDir = join(xdgConfigHome, 'opencode', 'plugins')
    mkdirSync(canonicalPluginsDir, { recursive: true })
    const seeded = variants.map((v) => {
      const canonical = join(canonicalPluginsDir, v.pluginFile)
      const legacy = join(userData, v.legacyDir, 'shared', 'plugins', v.pluginFile)
      const overlayDir = join(userData, v.overlayRoot, 'existing-overlay', 'plugins')
      const overlay = join(overlayDir, v.pluginFile)
      mkdirSync(overlayDir, { recursive: true })
      for (const file of [canonical, legacy, overlay]) {
        writeFileSync(file, sentinel, 'utf8')
      }
      return { canonical, legacy, overlay }
    })
    for (const denied of [waiting, chatDefault, terminalChatOverrides]) {
      refreshInstalledOpenCodeStatusPlugins(denied)
      for (const p of seeded) {
        expect([p.canonical, p.legacy, p.overlay].map((f) => readFileSync(f, 'utf8'))).toEqual([
          sentinel,
          sentinel,
          sentinel
        ])
      }
    }
    const [oc1, oc2] = seeded
    refreshInstalledOpenCodeStatusPlugins({
      ...chatDefault,
      nativeChatProviders: { opencode: false }
    })
    expect(readFileSync(oc1.canonical, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1.legacy, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1.overlay, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc2.canonical, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc2.legacy, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc2.overlay, 'utf8')).toBe(sentinel)

    refreshInstalledOpenCodeStatusPlugins({
      agentHookAdmission: { version: 2, state: 'new' },
      agentDefaultSurface: 'chat'
    })
    expect(readFileSync(oc2.canonical, 'utf8')).not.toBe(sentinel)

    currentSettings = { ...chatDefault, nativeChatProviders: { opencode: false } }
    const grantedCustomOcEnv: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir
    }
    buildPtyHostEnv(
      'pty-opencode-cli-custom',
      grantedCustomOcEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(grantedCustomOcEnv.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(
      existsSync(
        join(
          assertInsideRoot(grantedCustomOcEnv.OPENCODE_CONFIG_DIR),
          'plugins',
          'orca-opencode-status.js'
        )
      )
    ).toBe(true)

    // 2. MiMo Code: waiting, Chat, and disabled skip overlay/mirror/env while preserving legacy auth carry-over and env restoration.
    const mimoSourceDir = join(root, 'custom-mimo')
    mkdirSync(mimoSourceDir, { recursive: true })
    writeFileSync(join(mimoSourceDir, 'config.json'), '{"user":true}', 'utf8')
    const legacyMimoAuth = join(userData, 'mimocode-hooks', 'shared', 'data', 'auth.json')
    mkdirSync(join(userData, 'mimocode-hooks', 'shared', 'data'), { recursive: true })
    writeFileSync(legacyMimoAuth, '{"token":"legacy"}', 'utf8')

    currentSettings = chatDefault
    const staleMimoOverlay = join(userData, 'mimocode-hooks', 'config-overlays', 'stale')
    const mimoDeniedEnv: Record<string, string> = {
      HOME: tempHome,
      XDG_DATA_HOME: xdgDataHome,
      MIMOCODE_CONFIG_DIR: staleMimoOverlay,
      ORCA_MIMOCODE_CONFIG_DIR: staleMimoOverlay,
      ORCA_MIMOCODE_SOURCE_CONFIG_DIR: mimoSourceDir
    }
    buildPtyHostEnv(
      'pty-mimo-chat-denied',
      mimoDeniedEnv,
      baseOpts({ launchAgent: 'mimo-code', launchCommand: 'mimo' }),
      readPermission
    )
    expect(mimoDeniedEnv.MIMOCODE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(mimoDeniedEnv.ORCA_MIMOCODE_CONFIG_DIR).toBeUndefined()
    expect(existsSync(join(userData, 'mimocode-hooks', 'config'))).toBe(false)
    expect(existsSync(join(userData, 'mimocode-hooks', 'config-overlays'))).toBe(false)
    expect(readFileSync(join(xdgDataHome, 'mimocode', 'auth.json'), 'utf8')).toBe(
      '{"token":"legacy"}'
    )
    expect(existsSync(`${legacyMimoAuth}.migrated`)).toBe(true)

    const mimoDisabledEnv: Record<string, string> = {
      HOME: tempHome,
      MIMOCODE_CONFIG_DIR: mimoSourceDir
    }
    buildPtyHostEnv(
      'pty-mimo-disabled',
      mimoDisabledEnv,
      baseOpts({
        launchAgent: 'mimo-code',
        launchCommand: 'mimo',
        disabledTuiAgents: ['mimo-code']
      })
    )
    expect(mimoDisabledEnv.MIMOCODE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(existsSync(join(userData, 'mimocode-hooks', 'config-overlays'))).toBe(false)

    currentSettings = { ...chatDefault, nativeChatProviders: { 'mimo-code': false } }
    const mimoCliEnv: Record<string, string> = {
      HOME: tempHome,
      MIMOCODE_CONFIG_DIR: mimoSourceDir
    }
    buildPtyHostEnv(
      'pty-mimo-cli',
      mimoCliEnv,
      baseOpts({ launchAgent: 'mimo-code', launchCommand: 'mimo' }),
      readPermission
    )
    const mimoOverlay = assertInsideRoot(mimoCliEnv.MIMOCODE_CONFIG_DIR)
    expect(mimoOverlay).toBe(mimoCliEnv.ORCA_MIMOCODE_CONFIG_DIR)
    expect(mimoCliEnv.ORCA_MIMOCODE_SOURCE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(existsSync(join(mimoOverlay, 'plugins', 'orca-mimocode-status.js'))).toBe(true)

    // 3. Pi, OMP, and Prime: waiting blocks all three (including native OMP fallback);
    //    WSL OMP drvfs and Pi guest paths never authorize native ~/.omp or ~/.pi writes; CLI-only Prime installs after Chat choice.
    currentSettings = waiting
    const ompWaitingEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: ompDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir
    }
    buildPtyHostEnv(
      'pty-omp-waiting',
      ompWaitingEnv,
      baseOpts({ launchAgent: 'omp', launchCommand: 'omp' }),
      readPermission
    )
    expect(existsSync(join(ompDir, 'extensions'))).toBe(false)
    expect(existsSync(join(userData, 'omp-managed-status-extension', 'orca-agent-status.ts'))).toBe(
      false
    )
    expect(ompWaitingEnv.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    expect(
      assertInsideRoot(ompWaitingEnv.ORCA_OMP_FRESH_CONFIG).startsWith(`${resolve(userData)}${sep}`)
    ).toBe(true)

    const piWaitingEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: piDir,
      ORCA_PI_SOURCE_AGENT_DIR: piDir
    }
    buildPtyHostEnv(
      'pty-pi-waiting',
      piWaitingEnv,
      baseOpts({ launchAgent: 'pi', launchCommand: 'pi' }),
      readPermission
    )
    expect(piWaitingEnv.PI_CODING_AGENT_DIR).toBe(piDir)
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)

    buildPtyHostEnv(
      'pty-prime-waiting',
      {
        HOME: tempHome,
        PRIME_AGENT_CODING_AGENT_DIR: primeDir,
        ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
      },
      baseOpts({ launchAgent: 'prime-agent', launchCommand: 'prime-agent' }),
      readPermission
    )
    expect(existsSync(join(primeDir, 'extensions'))).toBe(false)

    const wslOmpDrvfsEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: ompDir,
      ORCA_OMP_SOURCE_AGENT_DIR: ompDir
    }
    buildPtyHostEnv(
      'pty-omp-wsl-drvfs-waiting',
      wslOmpDrvfsEnv,
      baseOpts({
        launchAgent: 'omp',
        launchCommand: 'omp',
        isWsl: true,
        wslDistro: 'Ubuntu',
        wslHookRelay: new FakeWslHookRelayManager({})
      }),
      readPermission
    )
    expect(existsSync(join(ompDir, 'extensions'))).toBe(false)
    expect(wslOmpDrvfsEnv.ORCA_OMP_SOURCE_AGENT_DIR).toBeUndefined()
    const drvfsExtension = assertInsideRoot(wslOmpDrvfsEnv.ORCA_OMP_STATUS_EXTENSION)
    expect(
      drvfsExtension.startsWith(`${resolve(join(userData, 'omp-managed-status-extension'))}${sep}`)
    ).toBe(true)
    expect(existsSync(drvfsExtension)).toBe(true)

    const wslPiEnv: Record<string, string> = {
      HOME: tempHome,
      PI_CODING_AGENT_DIR: piDir,
      ORCA_PI_SOURCE_AGENT_DIR: piDir
    }
    buildPtyHostEnv(
      'pty-pi-wsl-waiting',
      wslPiEnv,
      baseOpts({
        launchAgent: 'pi',
        launchCommand: 'pi',
        isWsl: true,
        wslDistro: 'Ubuntu',
        wslHookRelay: new FakeWslHookRelayManager({
          guestPiDir: '/home/wsl-user/.orca-relay/pi'
        })
      }),
      readPermission
    )
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)
    expect(wslPiEnv.ORCA_PI_SOURCE_AGENT_DIR).toBe('/home/wsl-user/.orca-relay/pi')

    currentSettings = chatDefault
    buildPtyHostEnv(
      'pty-prime-chat-default',
      {
        HOME: tempHome,
        PRIME_AGENT_CODING_AGENT_DIR: primeDir,
        ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: primeDir
      },
      baseOpts({ launchAgent: 'prime-agent', launchCommand: 'prime-agent' }),
      readPermission
    )
    expect(existsSync(join(primeDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)
    expect(existsSync(join(piDir, 'extensions'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions'))).toBe(false)

    // 4. Pi RPC gate: blocks waiting and Chat; installs when resolved to CLI.
    const rpcPiDir = join(root, 'pi-rpc-agent')
    const baseGlobalSettings = getDefaultSettings(tempHome)
    const gates = structuredAgentSettingGates(() => ({ ...baseGlobalSettings, ...currentSettings }))
    for (const denied of [waiting, chatDefault]) {
      currentSettings = denied
      expect(gates.piManagedExtensionsEnabled?.()).toBe(false)
      await installPiRpcManagedExtensions(rpcPiDir, gates.piManagedExtensionsEnabled)
      expect(existsSync(join(rpcPiDir, 'extensions'))).toBe(false)
    }
    currentSettings = { ...chatDefault, nativeChatProviders: { pi: false } }
    expect(gates.piManagedExtensionsEnabled?.()).toBe(true)
    await installPiRpcManagedExtensions(rpcPiDir, gates.piManagedExtensionsEnabled)
    expect(existsSync(join(rpcPiDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)

    // 5. Pi terminal MCP: flipping Pi to Chat mid-probe skips persistent write and uses launch-scoped delivery.
    const piMcpDir = join(root, 'pi-mcp-agent')
    await changeBotToolEntries(mcpHostListFolder(), () => [
      {
        server: { name: 'plain', url: 'https://plain.example.test/mcp' },
        extras: { id: 'id-plain-001' }
      }
    ])
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    let probeSwitchedToChat = false
    const probeGate = createServer((socket) => {
      probeSwitchedToChat = true
      currentSettings = chatDefault
      socket.end()
    })
    const probePort = await new Promise<number>((resolveListen) => {
      probeGate.listen(0, '127.0.0.1', () => {
        const addr = probeGate.address()
        resolveListen(typeof addr === 'object' && addr ? addr.port : 0)
      })
    })
    try {
      const probeScript = join(root, 'fake-pi.cjs')
      writeFileSync(
        probeScript,
        `const net=require('node:net');const s=net.connect(${probePort},'127.0.0.1');s.on('end',()=>{console.log('1.0.0');process.exit(0)});\n`,
        'utf8'
      )
      makeExecutable(binDir, 'pi', `exec "${process.execPath}" "${probeScript}"`)
      currentSettings = { ...chatDefault, nativeChatProviders: { pi: false } }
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
          getSettings: () => currentSettings
        }
      )
      expect(probeSwitchedToChat).toBe(true)
      expect(mcpResult.command).toContain('--extension')
      expect(mcpResult.command).toContain(assertInsideRoot(join(userData, 'mcp-terminal-launch')))
      expect(mcpEnv[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
      expect(existsSync(join(assertInsideRoot(piMcpDir), 'extensions'))).toBe(false)
    } finally {
      probeGate.close()
    }
  })

  it('filters bare-shell PATH candidates on native v3, keys cache by eligible IDs, and preserves WSL guest readiness', async () => {
    const binDir = join(root, 'bare-shell-bin')
    mkdirSync(binDir, { recursive: true })
    for (const cli of ['opencode', 'opencode2', 'pi', 'omp']) {
      makeExecutable(binDir, cli, 'exit 0')
    }
    process.env.PATH = binDir

    const waiting: AgentHookWriteSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentDefaultSurface: 'terminal'
    }
    expect([...(await detectBareShellPluginAgentsOnPath(waiting))]).toEqual([])
    expect([
      ...(await detectBareShellPluginAgentsOnPath({
        agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
        agentDefaultSurface: 'chat',
        nativeChatProviders: { opencode: false }
      }))
    ]).toEqual(['opencode'])
    expect(
      [
        ...(await detectBareShellPluginAgentsOnPath({
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
          agentDefaultSurface: 'chat',
          nativeChatProviders: { opencode: false, pi: false }
        }))
      ].sort()
    ).toEqual(['opencode', 'pi'])
    expect([...(await detectBareShellPluginAgentsOnPath(waiting, { isWsl: true }))].sort()).toEqual(
      ['omp', 'opencode', 'opencode2', 'pi']
    )

    expect(
      await awaitExplicitAgentPluginGuestReadiness({
        isWsl: true,
        distro: 'Ubuntu',
        launchAgent: 'claude',
        settings: waiting,
        manager: new FakeWslHookRelayManager({
          claudeAgentView: { pluginDir: '/home/wsl/.orca/claude', configDir: '/home/wsl/.claude' }
        })
      })
    ).toBe(true)
  })

  it('resolves WSL target before birth-proof join, blocks native launches until proof settles, and keeps pending native writes off', async () => {
    const sentinel = '// sentinel-pending-proof\n'
    const legacyPluginsDir = join(userData, 'opencode-hooks', 'shared', 'plugins')
    mkdirSync(legacyPluginsDir, { recursive: true })
    writeFileSync(join(legacyPluginsDir, 'orca-opencode-status.js'), sentinel, 'utf8')

    let settings: GlobalSettings = getDefaultSettings(tempHome)
    const gate = Promise.withResolvers<'absent'>()
    const proof = startAgentHookBirthProof(
      {
        profileBornThisLoad: true,
        updateSettingsAndFlush: async (updates) => {
          settings = { ...settings, ...updates }
        }
      },
      {
        active: true,
        isServeMode: false,
        rootTrace: 'absent',
        waitMs: 5_000,
        readFootprint: () => gate.promise
      }
    )
    expect(proof).not.toBeNull()

    const emptyCodexResume = (command: string | undefined) => ({
      command,
      codexResumeHome: null,
      notifyResumeUnavailable: false,
      droppedResumeArgv: false,
      providerSession: null
    })
    const noResumeDeps = {
      prepareCodexResumeHome: () => null,
      resolveCodexResumeLaunch: async (command: string | undefined) => emptyCodexResume(command),
      noCodexResumeLaunch: emptyCodexResume,
      reconcileSharedRuntimeResumeHome: async () => '',
      stripSequencedStartupResumeArgv: <T extends Record<string, string> | undefined>(env: T) =>
        env,
      getSettings: () => settings
    }
    const baseSpawnArgs = {
      launchAgent: 'opencode' as const,
      command: 'opencode',
      resumeProviderSession: undefined,
      env: { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome },
      cwd: root,
      shellOverride: undefined,
      expectedWslDistro: null,
      codexSelectionTarget: { runtime: 'host' as const },
      preAdopted: false,
      isDaemonHostSpawn: true,
      callerNamedSession: false,
      mintedSessionId: true,
      resumeOnSelectedAccount: false,
      emptySessionIdSkipsHostEnv: false,
      requestedAgentTeamsPath: undefined,
      provider: { supportsGitCredentialGuardHost: () => false, hasPty: () => false },
      deps: noResumeDeps
    }

    try {
      let nativeSettled = false
      const nativePending = resolvePtySpawnHostEnv({
        ...baseSpawnArgs,
        sessionId: 'pty-native-waits-proof'
      }).then((result) => {
        nativeSettled = true
        return result
      })

      // WSL launch resolves execution target before joining proof and does not block on native birth proof.
      const wslResult = await resolvePtySpawnHostEnv({
        ...baseSpawnArgs,
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user',
        shellOverride: 'wsl.exe',
        expectedWslDistro: 'Ubuntu',
        codexSelectionTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        isDaemonHostSpawn: false,
        sessionId: 'pty-wsl-skips-proof',
        mintedSessionId: false
      })
      expect(wslResult.skipCodexHomeEnv).toBe(false)
      expect(nativeSettled).toBe(false)
      buildPtyHostEnv(
        'pty-wsl-while-proof-pending',
        { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome },
        baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode', isWsl: true }),
        () => false
      )
      expect(readFileSync(join(legacyPluginsDir, 'orca-opencode-status.js'), 'utf8')).toBe(sentinel)

      gate.resolve('absent')
      await proof
      const nativeResult = await nativePending
      expect(nativeSettled).toBe(true)
      expect(nativeResult.env?.ORCA_OPENCODE_AGENT).toBeUndefined()
      expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)
      expect(readFileSync(join(legacyPluginsDir, 'orca-opencode-status.js'), 'utf8')).toBe(sentinel)

      // Launch failure with a minted session ID rejects cleanly without leaving plugin writes behind.
      await expect(
        resolvePtySpawnHostEnv({ ...baseSpawnArgs, sessionId: '../escape-invalid-id' })
      ).rejects.toThrow('Invalid PTY session id')
      expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)
    } finally {
      gate.resolve('absent')
      await proof
    }
  })
})
