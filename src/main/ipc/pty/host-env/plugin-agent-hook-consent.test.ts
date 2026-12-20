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
import { OPENCODE_STARTUP_PROMPT_NONCE_ENV } from '../../../../shared/agent-launch/startup/opencode-startup-prompt'
import { OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY } from '../../../../shared/agent-launch/plugins/opencode/opencode-startup-prompt-install'
import { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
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
  'ORCA_OPENCODE_AGENT',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'ORCA_OPENCODE_PLUGIN_API',
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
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
    private readonly expectedAgent: 'opencode' | 'opencode2',
    private readonly guestOverlayPath: string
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
    return agent === this.expectedAgent ? this.guestOverlayPath : null
  }

  override getGuestAgentPath(): string | null {
    return null
  }

  override getClaudeAgentView(): { pluginDir: string; configDir: string } | null {
    return null
  }
}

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

  it('enforces live consent across OpenCode variants (canonical, custom, legacy, startup refresh, WSL guest parity), Pi/OMP/Prime, and mid-probe Pi MCP', async () => {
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

    const sentinel = '// sentinel-stale-plugin\n'
    const customOcDir = join(root, 'custom-opencode')
    mkdirSync(customOcDir, { recursive: true })

    const variantFixtures: readonly {
      agent: 'opencode' | 'opencode2'
      pluginFile: string
      legacyDir: string
      overlayRoot: string
    }[] = [
      {
        agent: 'opencode',
        pluginFile: 'orca-opencode-status.js',
        legacyDir: 'opencode-hooks',
        overlayRoot: 'opencode-config-overlays'
      },
      {
        agent: 'opencode2',
        pluginFile: 'orca-opencode2-status.js',
        legacyDir: 'opencode2-hooks',
        overlayRoot: 'opencode2-config-overlays'
      }
    ]

    // Seed pre-existing legacy shared plugins so source capture and startup refresh are proven not to touch them.
    for (const variant of variantFixtures) {
      const legacyPluginsDir = join(userData, variant.legacyDir, 'shared', 'plugins')
      mkdirSync(legacyPluginsDir, { recursive: true })
      writeFileSync(join(legacyPluginsDir, variant.pluginFile), sentinel, 'utf8')
    }

    // Both OpenCode variants stay untouched before an answer and after decline across canonical, custom, and legacy roots.
    const deniedStates: readonly AgentHookConsentGlobalSettings[] = [
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION },
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookPrompt: 'never' },
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all',
        agentHookConsent: { opencode: 'declined', opencode2: 'declined' }
      }
    ]
    for (const [index, deniedState] of deniedStates.entries()) {
      currentSettings = deniedState
      for (const variant of variantFixtures) {
        const deniedCanonicalEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome
        }
        buildPtyHostEnv(
          `pty-${variant.agent}-denied-canonical-${index}`,
          deniedCanonicalEnv,
          baseOpts({ launchAgent: variant.agent, launchCommand: variant.agent }),
          readPermission
        )
        expect(deniedCanonicalEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
        expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)

        const deniedCustomEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome,
          OPENCODE_CONFIG_DIR: customOcDir
        }
        buildPtyHostEnv(
          `pty-${variant.agent}-denied-custom-${index}`,
          deniedCustomEnv,
          baseOpts({ launchAgent: variant.agent, launchCommand: variant.agent }),
          readPermission
        )
        expect(deniedCustomEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
        expect(deniedCustomEnv.OPENCODE_CONFIG_DIR).toBe(customOcDir)
        expect(deniedCustomEnv.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
        expect(deniedCustomEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBeUndefined()
        expect(existsSync(join(userData, variant.overlayRoot))).toBe(false)
        expect(existsSync(join(customOcDir, 'plugins'))).toBe(false)

        // Inherited overlay env still restores the user's source dir when denied.
        const staleOverlayDir = join(userData, variant.overlayRoot, 'inherited-overlay')
        const inheritedOverlayEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome,
          OPENCODE_CONFIG_DIR: staleOverlayDir,
          ORCA_OPENCODE_CONFIG_DIR: staleOverlayDir,
          ORCA_OPENCODE_SOURCE_CONFIG_DIR: customOcDir,
          ORCA_OPENCODE_AGENT: variant.agent
        }
        buildPtyHostEnv(
          `pty-${variant.agent}-denied-restore-${index}`,
          inheritedOverlayEnv,
          baseOpts({ launchAgent: variant.agent, launchCommand: variant.agent }),
          readPermission
        )
        expect(inheritedOverlayEnv.OPENCODE_CONFIG_DIR).toBe(customOcDir)
        expect(inheritedOverlayEnv.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
        expect(inheritedOverlayEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBeUndefined()
        expect(inheritedOverlayEnv.ORCA_OPENCODE_AGENT).toBeUndefined()

        // Legacy shared plugins must remain untouched on denied launches.
        expect(
          readFileSync(
            join(userData, variant.legacyDir, 'shared', 'plugins', variant.pluginFile),
            'utf8'
          )
        ).toBe(sentinel)

        // WSL guest launches retain guest overlay selection while keeping local Windows legacy plugins untouched.
        const guestOverlayPath = `/home/wsl-user/.orca/${variant.agent}-guest-overlay`
        const wslRelayStub = new FakeWslHookRelayManager(variant.agent, guestOverlayPath)
        const wslEnv: Record<string, string> = {
          HOME: tempHome,
          XDG_CONFIG_HOME: xdgConfigHome
        }
        buildPtyHostEnv(
          `pty-${variant.agent}-wsl-guest-${index}`,
          wslEnv,
          baseOpts({
            launchAgent: variant.agent,
            launchCommand: variant.agent,
            isWsl: true,
            wslDistro: 'Ubuntu',
            wslHookRelay: wslRelayStub
          }),
          readPermission
        )
        expect(wslEnv.ORCA_OPENCODE_AGENT).toBe(variant.agent)
        expect(wslEnv.OPENCODE_CONFIG_DIR).toBe(guestOverlayPath)
        expect(wslEnv.ORCA_OPENCODE_CONFIG_DIR).toBe(guestOverlayPath)
        expect(
          readFileSync(
            join(userData, variant.legacyDir, 'shared', 'plugins', variant.pluginFile),
            'utf8'
          )
        ).toBe(sentinel)
        expect(existsSync(join(userData, variant.overlayRoot))).toBe(false)
      }
    }

    // Independent startup prompt still installs its own overlay while status hooks are denied.
    currentSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookPrompt: 'never' }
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
      promptOverlayDir.startsWith(
        `${resolve(join(userData, 'opencode-startup-prompt-overlays'))}${sep}`
      )
    ).toBe(true)
    expect(
      existsSync(
        join(promptOverlayDir, 'plugins', OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY, 'tui.js')
      )
    ).toBe(true)
    expect(existsSync(join(promptOverlayDir, 'plugins', 'orca-opencode-status.js'))).toBe(false)
    expect(existsSync(join(userData, 'opencode-config-overlays'))).toBe(false)

    // Seed canonical, legacy, and overlay plugins for both variants to verify full per-owner startup refresh gating.
    const canonicalPluginsDir = join(xdgConfigHome, 'opencode', 'plugins')
    mkdirSync(canonicalPluginsDir, { recursive: true })
    const seededPaths = variantFixtures.map((variant) => {
      const canonical = join(canonicalPluginsDir, variant.pluginFile)
      const legacy = join(userData, variant.legacyDir, 'shared', 'plugins', variant.pluginFile)
      const overlayDir = join(userData, variant.overlayRoot, 'existing-overlay', 'plugins')
      const overlay = join(overlayDir, variant.pluginFile)
      mkdirSync(overlayDir, { recursive: true })
      writeFileSync(canonical, sentinel, 'utf8')
      writeFileSync(legacy, sentinel, 'utf8')
      writeFileSync(overlay, sentinel, 'utf8')
      return { ...variant, canonical, legacy, overlay }
    })

    // Denied startup refresh (before answer and after decline) skips canonical, legacy, AND overlays for both variants.
    for (const deniedState of deniedStates) {
      refreshInstalledOpenCodeStatusPlugins(deniedState, true)
      for (const paths of seededPaths) {
        expect(readFileSync(paths.canonical, 'utf8')).toBe(sentinel)
        expect(readFileSync(paths.legacy, 'utf8')).toBe(sentinel)
        expect(readFileSync(paths.overlay, 'utf8')).toBe(sentinel)
      }
    }

    // Allowing only opencode refreshes opencode's canonical, legacy, and overlay while opencode2 stays untouched.
    const [oc1Paths, oc2Paths] = seededPaths
    refreshInstalledOpenCodeStatusPlugins(
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all',
        agentHookConsent: { opencode2: 'declined' }
      },
      true
    )
    expect(readFileSync(oc1Paths.canonical, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1Paths.legacy, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1Paths.overlay, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc2Paths.canonical, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc2Paths.legacy, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc2Paths.overlay, 'utf8')).toBe(sentinel)

    // Re-seed opencode and allow only opencode2 to verify symmetric per-owner isolation.
    writeFileSync(oc1Paths.canonical, sentinel, 'utf8')
    writeFileSync(oc1Paths.legacy, sentinel, 'utf8')
    writeFileSync(oc1Paths.overlay, sentinel, 'utf8')
    refreshInstalledOpenCodeStatusPlugins(
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all',
        agentHookConsent: { opencode: 'declined' }
      },
      true
    )
    expect(readFileSync(oc1Paths.canonical, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc1Paths.legacy, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc1Paths.overlay, 'utf8')).toBe(sentinel)
    expect(readFileSync(oc2Paths.canonical, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc2Paths.legacy, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc2Paths.overlay, 'utf8')).not.toBe(sentinel)

    // Granting opencode updates canonical and custom overlays while opencode2 stays denied (and vice versa).
    writeFileSync(oc1Paths.canonical, sentinel, 'utf8')
    writeFileSync(oc2Paths.canonical, sentinel, 'utf8')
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
    expect(readFileSync(oc1Paths.canonical, 'utf8')).not.toBe(sentinel)

    const grantedCustomOcEnv: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir
    }
    buildPtyHostEnv(
      'pty-opencode-granted-custom',
      grantedCustomOcEnv,
      baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode' }),
      readPermission
    )
    expect(grantedCustomOcEnv.ORCA_OPENCODE_AGENT).toBe('opencode')
    const grantedOverlayDir = assertInsideRoot(grantedCustomOcEnv.OPENCODE_CONFIG_DIR)
    expect(
      grantedOverlayDir.startsWith(`${resolve(join(userData, 'opencode-config-overlays'))}${sep}`)
    ).toBe(true)
    expect(existsSync(join(grantedOverlayDir, 'plugins', 'orca-opencode-status.js'))).toBe(true)

    const deniedOc2Env: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir
    }
    buildPtyHostEnv(
      'pty-opencode2-denied',
      deniedOc2Env,
      baseOpts({ launchAgent: 'opencode2', launchCommand: 'opencode2' }),
      readPermission
    )
    expect(deniedOc2Env.ORCA_OPENCODE_AGENT).toBeUndefined()
    expect(deniedOc2Env.OPENCODE_CONFIG_DIR).toBe(customOcDir)
    expect(readFileSync(oc2Paths.canonical, 'utf8')).toBe(sentinel)

    // Granting opencode2 updates its canonical and custom overlay under opencode2-config-overlays.
    currentSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { opencode2: 'granted' }
    }
    const grantedCustomOc2Env: Record<string, string> = {
      HOME: tempHome,
      XDG_CONFIG_HOME: xdgConfigHome,
      OPENCODE_CONFIG_DIR: customOcDir
    }
    buildPtyHostEnv(
      'pty-opencode2-granted-custom',
      grantedCustomOc2Env,
      baseOpts({ launchAgent: 'opencode2', launchCommand: 'opencode2' }),
      readPermission
    )
    expect(grantedCustomOc2Env.ORCA_OPENCODE_AGENT).toBe('opencode2')
    const grantedOverlay2Dir = assertInsideRoot(grantedCustomOc2Env.OPENCODE_CONFIG_DIR)
    expect(
      grantedOverlay2Dir.startsWith(`${resolve(join(userData, 'opencode2-config-overlays'))}${sep}`)
    ).toBe(true)
    expect(existsSync(join(grantedOverlay2Dir, 'plugins', 'orca-opencode2-status.js'))).toBe(true)

    // Switch off leaves unanswered consent profiles untouched (identical to base).
    writeFileSync(oc1Paths.canonical, sentinel, 'utf8')
    writeFileSync(oc1Paths.legacy, sentinel, 'utf8')
    writeFileSync(oc1Paths.overlay, sentinel, 'utf8')
    refreshInstalledOpenCodeStatusPlugins({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }, false)
    expect(readFileSync(oc1Paths.canonical, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1Paths.legacy, 'utf8')).not.toBe(sentinel)
    expect(readFileSync(oc1Paths.overlay, 'utf8')).not.toBe(sentinel)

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
