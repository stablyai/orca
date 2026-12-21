import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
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
import { createDaemonPtyEnvironment } from '../../../daemon/pty-subprocess/spawn-environment'
import { PI_TERMINAL_MCP_SERVERS_ENV } from '../../../mcp-servers/terminal/terminal-mcp-pi-adapter'
import { withSpawnTerminalMcpServers } from '../../../mcp-servers/terminal/terminal-mcp-spawn-step'
import { refreshInstalledOpenCodeStatusPlugins } from '../../../opencode/status-hooks/opencode-status-plugin-startup-refresh'
import {
  getDefaultPiAgentDir,
  ORCA_MANAGED_EXTENSION_MARKER
} from '../../../pi/managed-extensions/titlebar-extension-service'
import { installPiRpcManagedExtensions } from '../../../pi/rpc/launch/rpc-managed-extensions'
import { __resetShellStartupEnvCache } from '../../../pty/shell-startup/shell-startup-env'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import { assemblePtySpawnEnvDeletions } from '../spawn/spawn-env-deletions'
import { buildPtyHostEnv } from './assembly'
import { resolvePtySpawnHostEnv } from './spawn-host-env'
import type { BuildPtyHostEnvOptions } from './types'

const ISOLATED_ENV_KEYS = [
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  ...'HOME USERPROFILE HOMEDRIVE HOMEPATH SHELL PATH XDG_CONFIG_HOME XDG_DATA_HOME CODEX_HOME CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR ORCA_OPENCODE_AGENT ORCA_OPENCODE_CONFIG_DIR ORCA_OPENCODE_SOURCE_CONFIG_DIR ORCA_OPENCODE_PLUGIN_API MIMOCODE_HOME MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_HOME ORCA_MIMOCODE_SOURCE_HOME ORCA_MIMOCODE_CONFIG_DIR ORCA_MIMOCODE_SOURCE_CONFIG_DIR PI_CODING_AGENT_DIR ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_CODING_AGENT_DIR ORCA_OMP_SOURCE_AGENT_DIR ORCA_OMP_CODING_AGENT_DIR ORCA_OMP_STATUS_EXTENSION PRIME_AGENT_CODING_AGENT_DIR ORCA_PRIME_AGENT_SOURCE_AGENT_DIR ORCA_PRIME_AGENT_STATUS_EXTENSION PI_CONFIG_DIR'.split(
    ' '
  )
]

class FakeWslHookRelayManager extends WslHookRelayManager {
  constructor(
    private readonly config: Partial<{
      opencodeAgent: 'opencode' | 'opencode2'
      opencodeOverlay: string
      guestPiDir: string | null
      guestOmpExtension: string | null
      claudeAgentView: { pluginDir: string; configDir: string } | null
    }>
  ) {
    super({
      platform: () => 'linux',
      bridgePtyPresence: { count: () => 0, onChange: () => () => {} }
    })
  }
  override async ensureForDistro(): Promise<void> {}
  override getGuestEndpointFilePath = () => '/home/wsl-user/.orca/hook-endpoint'
  override getOpenCodeOverlayDir = (
    _d: string | null,
    agent: 'opencode' | 'opencode2' = 'opencode'
  ) => (agent === this.config.opencodeAgent ? (this.config.opencodeOverlay ?? null) : null)
  override getGuestAgentPath = (_d: string | null, kind: 'pi' | 'omp') =>
    kind === 'pi' ? (this.config.guestPiDir ?? null) : (this.config.guestOmpExtension ?? null)
  override getClaudeAgentView = () => this.config.claudeAgentView ?? null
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
    const [r, t] = [resolve(root), resolve(targetPath ?? '')]
    expect(t === r || t.startsWith(`${r}${sep}`)).toBe(true)
    return t
  }

  function writeFixture(filePath: string, content: string): string {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf8')
    return filePath
  }

  function makeExecutable(dir: string, name: string, scriptBody: string): string {
    const win = process.platform === 'win32'
    const file = writeFixture(
      join(dir, win ? `${name}.cmd` : name),
      win ? `@echo off\r\n${scriptBody}\r\n` : `#!/bin/sh\n${scriptBody}\n`
    )
    if (!win) {
      chmodSync(file, 0o755)
    }
    return file
  }

  function makePiNodeBin(dirName: string, scriptName: string, jsSource: string): string {
    const script = writeFixture(join(root, scriptName), jsSource)
    const dir = join(root, dirName)
    makeExecutable(
      dir,
      'pi',
      process.platform === 'win32'
        ? `"${process.execPath}" "${script}"`
        : `exec "${process.execPath}" "${script}"`
    )
    return dir
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-plugin-v3-'))
    ;[tempHome, userData, xdgConfigHome, xdgDataHome, piDir, ompDir, primeDir] =
      'home userData xdg-config xdg-data pi-agent omp-agent prime-agent'
        .split(' ')
        .map((segment) => join(root, segment))
    ;[tempHome, userData].forEach((dir) => mkdirSync(dir, { recursive: true }))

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
    prevEnv.forEach((value, key) => {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    })
    prevEnv.clear()
    __resetShellStartupEnvCache()
    if (root && resolve(root).startsWith(`${resolve(tmpdir())}${sep}`)) {
      rmSync(root, { recursive: true, force: true })
    }
    root = ''
  })

  const waitingV3: AgentHookWriteSettings = {
    agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
    agentDefaultSurface: 'terminal'
  }
  const v3Chat = (nativeChatProviders?: Record<string, boolean>): AgentHookWriteSettings => ({
    agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
    agentDefaultSurface: 'chat',
    ...(nativeChatProviders ? { nativeChatProviders } : {})
  })
  const baseOpts = (overrides: Partial<BuildPtyHostEnvOptions> = {}): BuildPtyHostEnvOptions => ({
    isPackaged: false,
    userDataPath: userData,
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: true,
    ...overrides
  })

  async function runPiMcpLaunch(
    agentDir: string,
    pathDir: string,
    getSettings: () => AgentHookWriteSettings
  ) {
    const env: Record<string, string> = {
      HOME: tempHome,
      PATH: pathDir,
      PI_CODING_AGENT_DIR: agentDir,
      ORCA_PI_SOURCE_AGENT_DIR: agentDir
    }
    const result = await withSpawnTerminalMcpServers(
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
        env,
        shell: process.platform === 'win32' ? 'cmd' : 'posix',
        connectionId: undefined,
        getSettings
      }
    )
    return { result, env }
  }

  function runDaemonOmpDeletion(
    sessionId: string,
    env: Record<string, string>,
    settings: GlobalSettings
  ) {
    const deletions = assemblePtySpawnEnvDeletions({
      env,
      callerEnvToDelete: undefined,
      agentTeamsEnvToDelete: [],
      isDaemonHostSpawn: true,
      connectionId: undefined,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false,
      codexResumeHomeSelected: false,
      settings
    })
    const daemonOpts = { sessionId, cols: 80, rows: 24, cwd: root, ...deletions }
    return { deletions, createDaemonEnv: () => createDaemonPtyEnvironment(daemonOpts) }
  }

  it('enforces the v3 write predicate across OpenCode 1/2, MiMo Code, Pi/OMP/Prime, RPC, and mid-probe Pi MCP while preserving non-hook behavior', async () => {
    const waiting = waitingV3
    const chatDefault = v3Chat()
    const terminalChatOverrides: AgentHookWriteSettings = {
      agentHookAdmission: { version: 3, phase: 'settled' },
      agentDefaultSurface: 'terminal',
      nativeChatProviders: Object.fromEntries(
        ['opencode', 'opencode2', 'mimo-code', 'pi', 'omp'].map((a) => [a, true])
      )
    }
    let currentSettings: AgentHookWriteSettings = waiting
    const readPermission = (agent: string): boolean =>
      isAgentHookWriteAllowed(currentSettings, agent)
    const runPty = (
      id: string,
      env: Record<string, string>,
      overrides: Partial<BuildPtyHostEnvOptions>
    ) => buildPtyHostEnv(id, env, baseOpts(overrides), readPermission)

    const sentinel = '// sentinel-stale-plugin\n'
    const customOcDir = join(root, 'custom-opencode')
    mkdirSync(customOcDir, { recursive: true })

    const variants = (['opencode', 'opencode2'] as const).map((agent) => ({
      agent,
      pluginFile: `orca-${agent}-status.js`,
      legacyDir: `${agent}-hooks`,
      overlayRoot: `${agent}-config-overlays`
    }))
    variants.forEach((v) =>
      writeFixture(join(userData, v.legacyDir, 'shared', 'plugins', v.pluginFile), sentinel)
    )

    // 1. OpenCode & OpenCode 2: waiting/Chat block canonical, custom, and legacy writes while keeping env restoration and WSL guest parity.
    for (const [index, denied] of [waiting, chatDefault, terminalChatOverrides].entries()) {
      currentSettings = denied
      for (const v of variants) {
        const ocOpts = { launchAgent: v.agent, launchCommand: v.agent }
        const ocBase = { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome }
        const canonicalEnv = runPty(
          `pty-${v.agent}-denied-canonical-${index}`,
          { ...ocBase },
          ocOpts
        )
        expect(canonicalEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
        expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)

        const staleOverlayDir = join(userData, v.overlayRoot, 'inherited-overlay')
        const inheritedEnv = runPty(
          `pty-${v.agent}-denied-restore-${index}`,
          {
            ...ocBase,
            OPENCODE_CONFIG_DIR: staleOverlayDir,
            ORCA_OPENCODE_CONFIG_DIR: staleOverlayDir,
            ORCA_OPENCODE_SOURCE_CONFIG_DIR: customOcDir,
            ORCA_OPENCODE_AGENT: v.agent
          },
          ocOpts
        )
        expect(inheritedEnv.OPENCODE_CONFIG_DIR).toBe(customOcDir)
        expect(inheritedEnv.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
        expect(inheritedEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR).toBeUndefined()
        expect(inheritedEnv.ORCA_OPENCODE_AGENT).toBeUndefined()

        const guestOverlayPath = `/home/wsl-user/.orca/${v.agent}-guest-overlay`
        const wslEnv = runPty(
          `pty-${v.agent}-wsl-guest-${index}`,
          { ...ocBase },
          {
            ...ocOpts,
            isWsl: true,
            wslDistro: 'Ubuntu',
            wslHookRelay: new FakeWslHookRelayManager({
              opencodeAgent: v.agent,
              opencodeOverlay: guestOverlayPath
            })
          }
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
    const startupPromptEnv = runPty(
      'pty-opencode-denied-startup-prompt',
      {
        HOME: tempHome,
        XDG_CONFIG_HOME: xdgConfigHome,
        OPENCODE_CONFIG_DIR: customOcDir,
        ORCA_OPENCODE_PLUGIN_API: 'v2',
        [OPENCODE_STARTUP_PROMPT_NONCE_ENV]: 'nonce-startup-prompt-1'
      },
      { launchAgent: 'opencode', launchCommand: 'opencode' }
    )
    const promptOverlayDir = assertInsideRoot(startupPromptEnv.OPENCODE_CONFIG_DIR)
    expect(startupPromptEnv.ORCA_OPENCODE_AGENT).toBeUndefined()
    expect(
      existsSync(
        join(promptOverlayDir, 'plugins', OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY, 'tui.js')
      )
    ).toBe(true)
    expect(existsSync(join(promptOverlayDir, 'plugins', 'orca-opencode-status.js'))).toBe(false)

    // Startup refresh gates OpenCode 1 and OpenCode 2 independently; old v2 records follow main.
    const canonicalPluginsDir = join(xdgConfigHome, 'opencode', 'plugins')
    const seeded = variants.map((v) =>
      [
        join(canonicalPluginsDir, v.pluginFile),
        join(userData, v.legacyDir, 'shared', 'plugins', v.pluginFile),
        join(userData, v.overlayRoot, 'existing-overlay', 'plugins', v.pluginFile)
      ].map((file) => writeFixture(file, sentinel))
    )
    for (const denied of [waiting, chatDefault, terminalChatOverrides]) {
      refreshInstalledOpenCodeStatusPlugins(denied)
      seeded.forEach((files) =>
        expect(files.map((f) => readFileSync(f, 'utf8'))).toEqual([sentinel, sentinel, sentinel])
      )
    }
    const [oc1, oc2] = seeded
    refreshInstalledOpenCodeStatusPlugins(v3Chat({ opencode: false }))
    expect(oc1.every((f) => readFileSync(f, 'utf8') !== sentinel)).toBe(true)
    expect(oc2.map((f) => readFileSync(f, 'utf8'))).toEqual([sentinel, sentinel, sentinel])
    refreshInstalledOpenCodeStatusPlugins({
      agentHookAdmission: { version: 2, state: 'new' },
      agentDefaultSurface: 'chat'
    })
    expect(readFileSync(oc2[0], 'utf8')).not.toBe(sentinel)

    currentSettings = v3Chat({ opencode: false })
    const grantedCustomOcEnv = runPty(
      'pty-opencode-cli-custom',
      { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome, OPENCODE_CONFIG_DIR: customOcDir },
      { launchAgent: 'opencode', launchCommand: 'opencode' }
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

    // 2. MiMo Code: waiting, Chat, and disabled v3 skip overlay/mirror/env while preserving legacy auth carry-over and legacy control.
    const mimoSourceDir = join(root, 'custom-mimo')
    writeFixture(join(mimoSourceDir, 'config.json'), '{"user":true}')
    const legacyMimoAuth = writeFixture(
      join(userData, 'mimocode-hooks', 'shared', 'data', 'auth.json'),
      '{"token":"legacy"}'
    )
    const mimoOpts = { launchAgent: 'mimo-code' as const, launchCommand: 'mimo' }

    currentSettings = chatDefault
    const staleMimoOverlay = join(userData, 'mimocode-hooks', 'config-overlays', 'stale')
    const mimoDeniedEnv = runPty(
      'pty-mimo-chat-denied',
      {
        HOME: tempHome,
        XDG_DATA_HOME: xdgDataHome,
        MIMOCODE_CONFIG_DIR: staleMimoOverlay,
        ORCA_MIMOCODE_CONFIG_DIR: staleMimoOverlay,
        ORCA_MIMOCODE_SOURCE_CONFIG_DIR: mimoSourceDir
      },
      mimoOpts
    )
    expect(mimoDeniedEnv.MIMOCODE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(mimoDeniedEnv.ORCA_MIMOCODE_CONFIG_DIR).toBeUndefined()
    expect(existsSync(join(userData, 'mimocode-hooks', 'config'))).toBe(false)
    expect(existsSync(join(userData, 'mimocode-hooks', 'config-overlays'))).toBe(false)
    expect(readFileSync(join(xdgDataHome, 'mimocode', 'auth.json'), 'utf8')).toBe(
      '{"token":"legacy"}'
    )
    expect(existsSync(`${legacyMimoAuth}.migrated`)).toBe(true)

    const [mimoDisabledV3Env, mimoLegacyDisabledEnv, mimoCliEnv] = [0, 1, 2].map(
      (): Record<string, string> => ({ HOME: tempHome, MIMOCODE_CONFIG_DIR: mimoSourceDir })
    )
    currentSettings = {
      agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
      agentDefaultSurface: 'terminal',
      disabledTuiAgents: ['mimo-code']
    }
    runPty('pty-mimo-disabled-v3', mimoDisabledV3Env, {
      ...mimoOpts,
      disabledTuiAgents: ['mimo-code']
    })
    expect(mimoDisabledV3Env.MIMOCODE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(existsSync(join(userData, 'mimocode-hooks', 'config-overlays'))).toBe(false)

    currentSettings = { agentDefaultSurface: 'terminal', disabledTuiAgents: ['mimo-code'] }
    runPty('pty-mimo-legacy-disabled', mimoLegacyDisabledEnv, {
      ...mimoOpts,
      disabledTuiAgents: ['mimo-code']
    })
    const legacyMimoOverlay = assertInsideRoot(mimoLegacyDisabledEnv.MIMOCODE_CONFIG_DIR)
    expect(legacyMimoOverlay).not.toBe(mimoSourceDir)
    expect(existsSync(join(legacyMimoOverlay, 'plugins', 'orca-mimocode-status.js'))).toBe(true)

    currentSettings = v3Chat({ 'mimo-code': false })
    runPty('pty-mimo-cli', mimoCliEnv, mimoOpts)
    const mimoOverlay = assertInsideRoot(mimoCliEnv.MIMOCODE_CONFIG_DIR)
    expect(mimoCliEnv.ORCA_MIMOCODE_CONFIG_DIR).toBe(mimoOverlay)
    expect(mimoCliEnv.ORCA_MIMOCODE_SOURCE_CONFIG_DIR).toBe(mimoSourceDir)
    expect(existsSync(join(mimoOverlay, 'plugins', 'orca-mimocode-status.js'))).toBe(true)

    const extFlags = (dir: string) => [
      existsSync(join(dir, 'extensions', 'orca-titlebar-spinner.ts')),
      existsSync(join(dir, 'extensions', 'orca-prefill.ts')),
      existsSync(join(dir, 'extensions', 'orca-agent-status.ts'))
    ]
    const agentEnv = (dir: string, kind: 'pi' | 'omp' | 'prime'): Record<string, string> =>
      kind === 'prime'
        ? {
            HOME: tempHome,
            PRIME_AGENT_CODING_AGENT_DIR: dir,
            ORCA_PRIME_AGENT_SOURCE_AGENT_DIR: dir
          }
        : {
            HOME: tempHome,
            PI_CODING_AGENT_DIR: dir,
            [kind === 'omp' ? 'ORCA_OMP_SOURCE_AGENT_DIR' : 'ORCA_PI_SOURCE_AGENT_DIR']: dir
          }

    // 3. Pi, OMP, and Prime: denial skips only status and native OMP fallback while preserving
    //    titlebar, prefill, fresh OMP config, and source-directory resolution; WSL stays isolated.
    currentSettings = waiting
    const ompWaitingEnv = runPty('pty-omp-waiting', agentEnv(ompDir, 'omp'), {
      launchAgent: 'omp',
      launchCommand: 'omp'
    })
    expect(extFlags(ompDir)).toEqual([true, true, false])
    expect(existsSync(join(userData, 'omp-managed-status-extension', 'orca-agent-status.ts'))).toBe(
      false
    )
    expect(ompWaitingEnv.ORCA_OMP_SOURCE_AGENT_DIR).toBe(ompDir)
    expect(ompWaitingEnv.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    expect(
      assertInsideRoot(ompWaitingEnv.ORCA_OMP_FRESH_CONFIG).startsWith(`${resolve(userData)}${sep}`)
    ).toBe(true)

    const piWaitingEnv = runPty('pty-pi-waiting', agentEnv(piDir, 'pi'), {
      launchAgent: 'pi',
      launchCommand: 'pi'
    })
    expect([piWaitingEnv.PI_CODING_AGENT_DIR, piWaitingEnv.ORCA_PI_SOURCE_AGENT_DIR]).toEqual([
      piDir,
      piDir
    ])
    expect(extFlags(piDir)).toEqual([true, true, false])

    // Denied native bare shell does not materialize Pi/OMP homes or OMP fallback status extension.
    const [bareShellPiDir, bareShellOmpDir] = ['bare-shell-pi', 'bare-shell-omp'].map((s) =>
      join(root, s)
    )
    ;[bareShellPiDir, bareShellOmpDir].forEach((d) => mkdirSync(d, { recursive: true }))
    const bareShellDeniedEnv = runPty(
      'pty-bare-shell-denied',
      { ...agentEnv(bareShellPiDir, 'pi'), ORCA_OMP_SOURCE_AGENT_DIR: bareShellOmpDir },
      { agentsOnPath: new Set(['pi', 'omp']) }
    )
    expect(existsSync(join(bareShellPiDir, 'extensions'))).toBe(false)
    expect(existsSync(join(bareShellOmpDir, 'extensions'))).toBe(false)
    expect(bareShellDeniedEnv.ORCA_OMP_STATUS_EXTENSION).toBeUndefined()

    runPty('pty-prime-waiting', agentEnv(primeDir, 'prime'), {
      launchAgent: 'prime-agent',
      launchCommand: 'prime-agent'
    })
    expect(existsSync(join(primeDir, 'extensions'))).toBe(false)

    const wslUbuntu = { isWsl: true, wslDistro: 'Ubuntu' }
    const d = (name: string) => join(root, name)
    const wslOmpDir = d('wsl-omp-agent')
    const wslOmpDrvfsEnv = runPty('pty-omp-wsl-drvfs-waiting', agentEnv(wslOmpDir, 'omp'), {
      launchAgent: 'omp',
      launchCommand: 'omp',
      ...wslUbuntu,
      wslHookRelay: new FakeWslHookRelayManager({})
    })
    expect(existsSync(join(wslOmpDir, 'extensions'))).toBe(false)
    expect(wslOmpDrvfsEnv.ORCA_OMP_SOURCE_AGENT_DIR).toBeUndefined()
    const drvfsExtension = assertInsideRoot(wslOmpDrvfsEnv.ORCA_OMP_STATUS_EXTENSION)
    expect(
      drvfsExtension.startsWith(`${resolve(userData, 'omp-managed-status-extension')}${sep}`)
    ).toBe(true)
    expect(existsSync(drvfsExtension)).toBe(true)

    // Persistent daemon env with ORCA_OMP_STATUS_EXTENSION cannot re-inject it on denied native OMP launches,
    // while WSL OMP launches preserve their drvfs extension through the same daemon boundary.
    currentSettings = chatDefault
    const ompChatNativeEnv = runPty('pty-omp-chat-daemon', agentEnv(ompDir, 'omp'), {
      launchAgent: 'omp',
      launchCommand: 'omp'
    })
    const baseGlobalSettings = getDefaultSettings(tempHome)
    const nativeDaemon = runDaemonOmpDeletion(
      'pty-omp-chat-daemon',
      ompChatNativeEnv,
      baseGlobalSettings
    )
    const wslDaemon = runDaemonOmpDeletion('pty-omp-wsl-daemon', wslOmpDrvfsEnv, baseGlobalSettings)
    expect(nativeDaemon.deletions.envToDelete).toContain('ORCA_OMP_STATUS_EXTENSION')
    expect(wslDaemon.deletions.envToDelete).not.toContain('ORCA_OMP_STATUS_EXTENSION')
    process.env.ORCA_OMP_STATUS_EXTENSION = drvfsExtension
    expect(nativeDaemon.createDaemonEnv().ORCA_OMP_STATUS_EXTENSION).toBeUndefined()
    expect(wslDaemon.createDaemonEnv().ORCA_OMP_STATUS_EXTENSION).toBe(drvfsExtension)
    delete process.env.ORCA_OMP_STATUS_EXTENSION

    const wslPiDir = d('wsl-pi-agent')
    const wslPiEnv = runPty('pty-pi-wsl-waiting', agentEnv(wslPiDir, 'pi'), {
      launchAgent: 'pi',
      launchCommand: 'pi',
      ...wslUbuntu,
      wslHookRelay: new FakeWslHookRelayManager({ guestPiDir: '/home/wsl-user/.orca-relay/pi' })
    })
    expect(existsSync(join(wslPiDir, 'extensions'))).toBe(false)
    expect(wslPiEnv.ORCA_PI_SOURCE_AGENT_DIR).toBe('/home/wsl-user/.orca-relay/pi')

    currentSettings = chatDefault
    runPty('pty-prime-chat-default', agentEnv(primeDir, 'prime'), {
      launchAgent: 'prime-agent',
      launchCommand: 'prime-agent'
    })
    expect(existsSync(join(primeDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)
    expect(existsSync(join(piDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-agent-status.ts'))).toBe(false)

    // 4. Pi RPC gate: denial skips status while installing titlebar and prefill; master-off installs nothing.
    const rpcDisabledPiDir = d('pi-rpc-disabled')
    const disabledGates = structuredAgentSettingGates(() => ({
      ...baseGlobalSettings,
      agentStatusHooksEnabled: false
    }))
    await installPiRpcManagedExtensions(rpcDisabledPiDir, disabledGates.piManagedExtensionsEnabled)
    expect(existsSync(join(rpcDisabledPiDir, 'extensions'))).toBe(false)

    const rpcPiDir = d('pi-rpc-agent')
    const gates = structuredAgentSettingGates(() => ({ ...baseGlobalSettings, ...currentSettings }))
    for (const denied of [waiting, chatDefault]) {
      currentSettings = denied
      expect(gates.piManagedExtensionsEnabled?.()).toBe(false)
      await installPiRpcManagedExtensions(rpcPiDir, gates.piManagedExtensionsEnabled)
      expect(extFlags(rpcPiDir)).toEqual([true, true, false])
    }
    currentSettings = v3Chat({ pi: false })
    expect(gates.piManagedExtensionsEnabled?.()).toBe(true)
    await installPiRpcManagedExtensions(rpcPiDir, gates.piManagedExtensionsEnabled)
    expect(existsSync(join(rpcPiDir, 'extensions', 'orca-agent-status.ts'))).toBe(true)

    // 5. Pi terminal MCP: flipping Pi to Chat mid-probe or after temp write discards persistent write
    //    and uses launch-scoped delivery; retained managed extensions after CLI->Chat avoid double registration.
    await changeBotToolEntries(mcpHostListFolder(), () => [
      {
        server: { name: 'plain', url: 'https://plain.example.test/mcp' },
        extras: { id: 'id-plain-001' }
      }
    ])
    let probeSwitchedToChat = false
    const probeGate = createServer((socket) => {
      probeSwitchedToChat = true
      currentSettings = chatDefault
      socket.end()
    })
    const probePort = await new Promise<number>((done) =>
      probeGate.listen(0, '127.0.0.1', () => {
        const addr = probeGate.address()
        done(typeof addr === 'object' && addr ? addr.port : 0)
      })
    )
    const launchDir = assertInsideRoot(join(userData, 'mcp-terminal-launch'))
    try {
      const binDir = makePiNodeBin(
        'bin',
        'fake-pi.cjs',
        `const net=require('node:net');const s=net.connect(${probePort},'127.0.0.1');s.on('end',()=>{console.log('1.0.0');process.exit(0)});\n`
      )
      currentSettings = v3Chat({ pi: false })
      const piMcpDir = d('pi-mcp-agent')
      const { result, env } = await runPiMcpLaunch(piMcpDir, binDir, () => currentSettings)
      expect(probeSwitchedToChat).toBe(true)
      expect(result.command).toContain('--extension')
      expect(result.command).toContain(launchDir)
      expect(env[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
      expect(existsSync(join(assertInsideRoot(piMcpDir), 'extensions'))).toBe(false)
    } finally {
      probeGate.close()
    }

    const staticBinDir = makePiNodeBin(
      'bin-static-pi',
      'fake-pi-static.cjs',
      "console.log('1.0.0')\n"
    )

    // Flipping Pi to Chat after temp file write (before atomic rename) discards the temp file and uses launch delivery.
    const piPostTempDir = d('pi-mcp-post-temp')
    const piPostTempExtDir = join(piPostTempDir, 'extensions')
    let postTempSettings: AgentHookWriteSettings = v3Chat({ pi: false })
    let sawTempBeforeRename = false
    const postTemp = await runPiMcpLaunch(piPostTempDir, staticBinDir, () => {
      if (
        existsSync(piPostTempExtDir) &&
        readdirSync(piPostTempExtDir).some((n) => n.endsWith('.tmp'))
      ) {
        sawTempBeforeRename = true
        postTempSettings = chatDefault
      }
      return postTempSettings
    })
    expect(sawTempBeforeRename).toBe(true)
    expect(existsSync(join(piPostTempExtDir, 'orca-mcp-servers.ts'))).toBe(false)
    expect(readdirSync(piPostTempExtDir)).toEqual([])
    expect(postTemp.result.command).toContain('--extension')
    expect(postTemp.result.command).toContain(launchDir)
    expect(postTemp.env[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')

    // Retained managed extension after CLI->Chat (current or older copy) uses a single registration without --extension.
    const piRetainedDir = d('pi-mcp-retained')
    const piRetainedFile = join(piRetainedDir, 'extensions', 'orca-mcp-servers.ts')
    const cliRetained = await runPiMcpLaunch(piRetainedDir, staticBinDir, () =>
      v3Chat({ pi: false })
    )
    expect(cliRetained.result.command).toBe('pi')
    expect(existsSync(piRetainedFile)).toBe(true)
    const chatRetained = await runPiMcpLaunch(piRetainedDir, staticBinDir, () => chatDefault)
    expect(chatRetained.result.command).toBe('pi')
    expect(chatRetained.env[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
    const oldManagedCopy = `// ${ORCA_MANAGED_EXTENSION_MARKER}\n// older retained copy\n`
    writeFileSync(piRetainedFile, oldManagedCopy, 'utf8')
    const oldRetained = await runPiMcpLaunch(piRetainedDir, staticBinDir, () => chatDefault)
    expect(oldRetained.result.command).toBe('pi')
    expect(oldRetained.env[PI_TERMINAL_MCP_SERVERS_ENV]).toContain('plain')
    expect(readFileSync(piRetainedFile, 'utf8')).toBe(oldManagedCopy)
  })

  it('filters bare-shell PATH candidates on native v3, keys cache by eligible IDs, and preserves WSL guest readiness', async () => {
    const binDir = join(root, 'bare-shell-bin')
    const exitCmd = process.platform === 'win32' ? 'exit /b 0' : 'exit 0'
    for (const cli of ['opencode', 'opencode2', 'pi', 'omp']) {
      makeExecutable(binDir, cli, exitCmd)
    }
    process.env.PATH = binDir

    const detect = async (s: AgentHookWriteSettings, o?: { isWsl?: boolean }) =>
      [...(await detectBareShellPluginAgentsOnPath(s, o))].sort()
    const piOnlyNative = v3Chat({ pi: false })
    expect(await detect(waitingV3)).toEqual([])
    expect(await detect(v3Chat({ opencode: false }))).toEqual(['opencode'])
    expect(await detect(v3Chat({ opencode: false, pi: false }))).toEqual(['opencode', 'pi'])
    // Alternating native and WSL calls keep independent bounded cache slots without evicting each other.
    expect(await detect(piOnlyNative)).toEqual(['pi'])
    expect(await detect(waitingV3, { isWsl: true })).toEqual(['omp', 'opencode', 'opencode2', 'pi'])
    const emptyBinDir = join(root, 'empty-bare-shell-bin')
    mkdirSync(emptyBinDir, { recursive: true })
    process.env.PATH = emptyBinDir
    expect(await detect(piOnlyNative)).toEqual(['pi'])
    expect(await detect(waitingV3, { isWsl: true })).toEqual(['omp', 'opencode', 'opencode2', 'pi'])

    expect(
      await awaitExplicitAgentPluginGuestReadiness({
        isWsl: true,
        distro: 'Ubuntu',
        launchAgent: 'claude',
        settings: waitingV3,
        manager: new FakeWslHookRelayManager({
          claudeAgentView: { pluginDir: '/home/wsl/.orca/claude', configDir: '/home/wsl/.claude' }
        })
      })
    ).toBe(true)
  })

  it('resolves WSL target before birth-proof join, blocks native launches until proof settles, and keeps pending native writes off', async () => {
    const sentinel = '// sentinel-pending-proof\n'
    const legacyPlugin = writeFixture(
      join(userData, 'opencode-hooks', 'shared', 'plugins', 'orca-opencode-status.js'),
      sentinel
    )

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
      deps: {
        prepareCodexResumeHome: () => null,
        resolveCodexResumeLaunch: async (command: string | undefined) => emptyCodexResume(command),
        noCodexResumeLaunch: emptyCodexResume,
        reconcileSharedRuntimeResumeHome: async () => '',
        stripSequencedStartupResumeArgv: <T extends Record<string, string> | undefined>(env: T) =>
          env,
        getSettings: () => settings
      }
    }

    try {
      let nativeSettled = false
      const nativePending = resolvePtySpawnHostEnv({
        ...baseSpawnArgs,
        sessionId: 'pty-native-waits-proof'
      }).then((result) => ((nativeSettled = true), result))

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
      buildPtyHostEnv(
        'pty-wsl-while-proof-pending',
        { HOME: tempHome, XDG_CONFIG_HOME: xdgConfigHome },
        baseOpts({ launchAgent: 'opencode', launchCommand: 'opencode', isWsl: true }),
        () => false
      )
      expect([
        wslResult.skipCodexHomeEnv,
        nativeSettled,
        readFileSync(legacyPlugin, 'utf8')
      ]).toEqual([false, false, sentinel])

      gate.resolve('absent')
      await proof
      const nativeResult = await nativePending
      expect([
        nativeSettled,
        nativeResult.env?.ORCA_OPENCODE_AGENT,
        existsSync(join(xdgConfigHome, 'opencode')),
        readFileSync(legacyPlugin, 'utf8')
      ]).toEqual([true, undefined, false, sentinel])

      // Launch failure after host preparation begins sweeps the minted session ID without leaving plugin writes behind.
      await expect(
        resolvePtySpawnHostEnv({
          ...baseSpawnArgs,
          sessionId: 'pty-prep-failure-after-start',
          provider: {
            supportsGitCredentialGuardHost: () => {
              throw new Error('injected prep failure')
            },
            hasPty: () => false
          }
        })
      ).rejects.toThrow('injected prep failure')
      expect(existsSync(join(xdgConfigHome, 'opencode'))).toBe(false)
    } finally {
      gate.resolve('absent')
      await proof
    }
  })
})
