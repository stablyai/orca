import { waitingPlugins } from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { installManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-startup'
import { openCodeHookService, openCode2HookService } from '../../opencode/status-hooks/hook-service'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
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
import { readClaudePermissionHookLaunch } from './claude-permission-hook'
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
    waitingPlugins.clear()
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
        ...ptyHookSettings(() => settings, opts.isWsl === true).options(),
        ...opts
      }
    )
  }

  const pluginAgents = ['opencode', 'opencode2', 'pi', 'omp'] as const
  function waitingSettings(): GlobalSettings {
    return {
      ...selected(),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true },
      agentCmdOverrides: Object.fromEntries(
        pluginAgents.map((agent) => [agent, `"${process.execPath}"`])
      )
    }
  }

  const plugin = (dir: string, agent = 'opencode') =>
    join(dir, 'plugins', `orca-${agent}-status.js`)

  it('installs only selected status files in explicit and bare shells, retaining fresh OMP config', () => {
    const status = (dir: string) => existsSync(join(dir, 'extensions', 'orca-agent-status.ts'))
    for (const dir of [piDir, ompDir, primeDir]) {
      mkdirSync(dir)
    }
    const bare = launch(selected('pi'), { agentsOnPath: new Set(['pi', 'omp']) })
    expect([status(piDir), status(ompDir)]).toEqual([true, false])
    expect(bare.ORCA_OMP_STATUS_EXTENSION).toBe(join(ompDir, 'extensions', 'orca-agent-status.ts'))
    const omp = launch(selected('pi'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-prefill.ts'))).toBe(false)
    expect(existsSync(join(ompDir, 'extensions', 'orca-titlebar-spinner.ts'))).toBe(false)
    assertInsideRoot(omp.ORCA_OMP_FRESH_CONFIG)
    launch(selected('omp'), { launchAgent: 'omp', launchCommand: 'omp' })
    expect(status(ompDir)).toBe(true)
    launch(selected('pi'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(false)
    launch(selected('prime-agent'), { launchAgent: 'prime-agent', launchCommand: 'prime-agent' })
    expect(status(primeDir)).toBe(true)
  })

  it('leaves Chat untouched until the user enables one agent', async () => {
    const settings = waitingSettings()
    const source = join(root, 'custom')
    const name = '.orca-opencode-overlay-manifest.json'
    const saved = writeFixture(join(source, name), '{"user":"mine"}')
    const env = launch(
      settings,
      { agentsOnPath: new Set(['opencode', 'opencode2']) },
      { OPENCODE_CONFIG_DIR: source }
    )
    const copy = assertInsideRoot(env.ORCA_OPENCODE_CONFIG_DIR)
    const status = plugin(copy)
    const fallback = assertInsideRoot(env.ORCA_OMP_STATUS_EXTENSION)
    expect(env.ORCA_OPENCODE_AGENT).toBe('opencode')
    expect(readFileSync(saved, 'utf8')).toBe('{"user":"mine"}')
    expect(JSON.parse(readFileSync(join(copy, name), 'utf8')).topLevelEntries).toEqual([])
    writeFixture(join(source, 'later.txt'), 'keep')
    const startup = (state: GlobalSettings) =>
      reconcileStartupManagedAgentHooks({
        getSettings: () => state,
        isQuitting: () => false,
        shouldHydrateShellPath: false
      })
    await startup({
      ...settings,
      agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
    })
    expect([status, fallback].some(existsSync)).toBe(false)
    await startup(selected('opencode'))
    expect(existsSync(status)).toBe(true)
    expect(existsSync(join(copy, 'later.txt'))).toBe(false)
    expect(existsSync(fallback)).toBe(false)
    await startup(selected('omp'))
    expect(existsSync(fallback)).toBe(true)
  })

  // Left on for a Claude that asks first, the variable would drop the hook that delivers its approvals.
  it("keeps Orca's approval hook in every Claude launch the skip variable can't apply to", async () => {
    const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
    vi.stubEnv(name, undefined)
    vi.stubEnv('CLAUDE_CODE_PLUGIN_DIRS', undefined)
    vi.stubEnv('IS_SANDBOX', undefined)
    vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined)
    const uid = process.getuid && vi.spyOn(process, 'getuid').mockReturnValue(501)
    const hook = join(userData, 'claude-hook-plugin', 'orca-permission-hooks')
    const orca = [{ hooks: [{ type: 'command', command: '/h/.orca/agent-hooks/claude-hook.sh' }] }]
    writeFixture(
      join(hook, 'hooks', 'hooks.json'),
      JSON.stringify({ hooks: { PermissionRequest: orca } })
    )
    const claudeSettings = (hooks: object, defaultMode = 'default', rules: object = {}) =>
      writeFixture(
        join(root, 'claude-config', 'settings.json'),
        JSON.stringify({ permissions: { defaultMode, ...rules }, hooks })
      )
    const claude = async (launchCommand: string, value?: string, cwd = join(root, 'repo')) => {
      const env = {
        CLAUDE_CODE_PLUGIN_DIRS: '/user/plugin',
        ...(value === undefined ? {} : { [name]: value })
      }
      const start = { launchAgent: 'claude', launchCommand } as const
      const claudePermissionHook = await readClaudePermissionHookLaunch({ ...start, cwd }, env)
      const built = launch(selected('claude'), { ...start, claudePermissionHook }, env)
      return {
        value: built[name],
        plugins: built.CLAUDE_CODE_PLUGIN_DIRS?.split(delimiter),
        marked: built.ORCA_CLAUDE_KEEP_PERMISSION_HOOK
      }
    }
    const keeps = (value?: string) => ({
      value,
      plugins: ['/user/plugin', hook],
      marked: undefined
    })
    const drops = (value: string) => ({ value, plugins: ['/user/plugin'], marked: undefined })
    const refused = { value: '', plugins: ['/user/plugin', hook], marked: '1' }
    const bypass = 'claude --dangerously-skip-permissions'

    claudeSettings({ Stop: orca })
    expect(await claude(bypass)).toEqual(keeps())
    for (const value of ['1', 'true', 'YES', ' on ']) {
      expect(await claude(bypass, value)).toEqual(drops(value))
      expect(await claude('claude', value)).toEqual(keeps(value))
    }
    for (const command of [
      'claude --permission-mode bypassPermissions',
      'claude --permission-mode=bypassPermissions fix',
      'claude --permission-mode plan --dangerously-skip-permissions',
      'orca claude-teams --dangerously-skip-permissions',
      // An id is optional here, so what starts with a dash stays an option.
      'claude --resume --dangerously-skip-permissions',
      'claude --resume abc --dangerously-skip-permissions',
      'claude --append-system-prompt -- --dangerously-skip-permissions'
    ]) {
      expect(await claude(command, '1'), command).toEqual(drops('1'))
    }
    for (const command of [
      `claude "why does --dangerously-skip-permissions skip bypassPermissions?"`,
      'claude -- --dangerously-skip-permissions',
      'claude --append-system-prompt --dangerously-skip-permissions',
      'claude --permission-mode plan --append-system-prompt "--dangerously-skip-permissions"',
      'claude --resume abc --append-system-prompt --dangerously-skip-permissions',
      'claude --resume abc -n --permission-mode bypassPermissions',
      'claude --max-turns --dangerously-skip-permissions',
      'claude --resume abc',
      'claude --settings ./bypassPermissions.json',
      'claude --allow-dangerously-skip-permissions',
      'claude --permission-mode bypassPermissions --permission-mode plan'
    ]) {
      expect(await claude(command, '1'), command).toEqual(keeps('1'))
    }

    // The user's shell files export it for every pane; Orca's own setting for Claude wins.
    vi.stubEnv(name, '1')
    expect((await claude(bypass)).plugins).toEqual(['/user/plugin'])
    for (const value of ['0', 'false', '']) {
      expect(await claude(bypass, value)).toEqual(refused)
    }
    vi.stubEnv(name, undefined)

    claudeSettings({ Stop: orca }, 'bypassPermissions')
    expect(await claude('claude', '1')).toEqual(drops('1'))
    expect(await claude('claude --permission-mode plan', '1')).toEqual(keeps('1'))

    // Settings that hold the hook turn the variable off; an open session needs the plugin if they drop it.
    claudeSettings({ Stop: orca, PermissionRequest: orca }, 'bypassPermissions')
    expect(await claude(bypass, '1')).toEqual(keeps('1'))
    // So does anyone else's, whatever tool it is for; giving up Orca's too would gain nothing.
    const notify = [{ matcher: 'Write', hooks: [{ type: 'command', command: '/x/notify.sh' }] }]
    claudeSettings({ Stop: orca, PermissionRequest: notify })
    expect(await claude(bypass, '1')).toEqual(keeps('1'))
    claudeSettings({ Stop: orca, PermissionRequest: [] })
    expect(await claude(bypass, '1')).toEqual(drops('1'))
    // So do these settings.
    for (const rules of [
      { deny: ['WebFetch(domain:a.com)', 'Read(./.env)'] },
      { ask: ['Bash(git push:*)'] },
      { deny: ['Edit'] },
      { disableBypassPermissionsMode: 'disable' },
      { blockReadsOutsideWorkingDirectories: true }
    ]) {
      claudeSettings({ Stop: orca }, 'default', rules)
      expect(await claude(bypass, '1'), JSON.stringify(rules)).toEqual(keeps('1'))
    }
    claudeSettings({ Stop: orca }, 'default', { allow: ['Read(./.env)'], deny: ['Write(./x)'] })
    expect(await claude(bypass, '1')).toEqual(drops('1'))

    // A project's count in its start folder; the local file also comes from the main checkout, but not on Windows.
    claudeSettings({ Stop: orca })
    const repo = join(root, 'repo')
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], { cwd: repo })
    const [sub, linked] = [join(repo, 'sub'), join(root, 'linked', 'sub')]
    mkdirSync(sub, { recursive: true })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'x')
    git('worktree', 'add', '-q', dirname(linked))
    mkdirSync(linked)
    const fromMain = process.platform === 'win32' ? drops('1') : keeps('1')
    for (const [name, elsewhere] of [
      ['settings.local.json', fromMain],
      ['settings.json', drops('1')]
    ] as const) {
      const denies = JSON.stringify({ permissions: { deny: ['Read(./.env)'] } })
      const file = writeFixture(join(repo, '.claude', name), denies)
      expect(await claude(bypass, '1', repo), name).toEqual(keeps('1'))
      for (const cwd of [sub, dirname(linked), linked]) {
        expect(await claude(bypass, '1', cwd), `${name} ${cwd}`).toEqual(elsewhere)
      }
      rmSync(file)
    }

    if (uid) {
      uid.mockReturnValue(0)
      expect(await claude(bypass, '1')).toEqual(refused)
    }
  })

  it.each(['user', 'older'] as const)(
    'protects %s plugin destinations at install, launch and refresh',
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
      for (const [agent, service] of [
        ['opencode', openCodeHookService],
        ['opencode2', openCode2HookService]
      ] as const) {
        service.buildPtyEnv(agent, undefined, config, 'waiting')
        const copy = service.buildPtyEnv(
          `${agent}-copy`,
          source,
          config,
          'waiting'
        ).OPENCODE_CONFIG_DIR
        for (const dir of [config, assertInsideRoot(copy)]) {
          files.push(seed(plugin(dir, agent), 'ORCA_AGENT_HOOK_PORT'))
          files.push(
            seed(join(dir, 'plugins', `orca-${agent}-status-tui`, 'tui.js'), 'ORCA_AGENT_HOOK_PORT')
          )
        }
      }
      const env = launch(waitingSettings(), { agentsOnPath: new Set(['pi', 'omp']) })
      if (!old) {
        expect(env.ORCA_OMP_STATUS_EXTENSION).not.toBe(files[1])
      }
      const result = await installManagedAgentHooks(settings, { agents: pluginAgents })
      expect(result).toMatchObject(
        pluginAgents.map((agent) =>
          old ? { agent, state: 'installed' } : { agent, state: 'error', errorCode: 'EEXIST' }
        )
      )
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
      refreshInstalledOpenCodeStatusPlugins(settings)
      for (const launchAgent of ['opencode', 'opencode2'] as const) {
        launch(settings, { launchAgent })
      }
      verify()
    }
  )
})
