import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  type AgentHookConsentGlobalSettings
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { profileDropsClaudePermissionHook } from '../../claude/hooks/claude-permission-hook-placement'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import { ClaudeHookService, claudeHookService } from '../../claude/hook-service'
import { describeClaudeProfile } from '../../claude-accounts/profiles/claude-profile-paths'
import { provisionClaudeAccountProfile } from '../../claude-accounts/profiles/setup/claude-profile-setup'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import type { TargetAccount } from '../../runtime/agent-session/launch/structured-agent-account-route'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { grantCodexProjectTrust } from '../../codex/trust/project-trust/codex-project-trust-transaction'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { startDesktopAgentHooks } from './managed-agent-hook-startup'
import { _internals as reconciliation } from '../../codex/hooks/reconciliation/codex-hook-reconcile'

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks
} from './managed-agent-hook-controls'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

function suspension() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  return {
    entered: entered.promise,
    release: release.resolve,
    pause: () => {
      entered.resolve()
      return release.promise
    }
  }
}

let mirrorGate: ReturnType<typeof suspension> | undefined
let installGate: ReturnType<typeof suspension> | undefined
let refreshReplyGate: ReturnType<typeof suspension> | undefined
let activeWorkerPasses = 0
let failWorkerPasses = 0
let onWorkerPass: ((request: Parameters<typeof runCodexHookPassRequest>[0]) => void) | undefined
const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
  }
})
vi.mock('../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookPassOnTrustWorker: async (request: Parameters<typeof runCodexHookPassRequest>[0]) => {
    onWorkerPass?.(request)
    if (failWorkerPasses > 0) {
      failWorkerPasses -= 1
      throw new Error('trust worker failed')
    }
    if (request.mode === 'mirror' && mirrorGate) {
      await mirrorGate.pause()
    }
    if (request.mode === 'install' && installGate) {
      await installGate.pause()
    }
    activeWorkerPasses += 1
    let result: Awaited<ReturnType<typeof runCodexHookPassRequest>>
    try {
      result = await runCodexHookPassRequest(request)
    } finally {
      activeWorkerPasses -= 1
    }
    if (request.mode === 'refresh' && refreshReplyGate) {
      const gate = refreshReplyGate
      refreshReplyGate = undefined
      await gate.pause()
    }
    const toError = (err: { name: string; message: string; code?: string; path?: string }) =>
      Object.assign(new Error(err.message), err)
    return {
      ...result,
      ...(result.config && 'error' in result.config
        ? { config: { error: toError(result.config.error) } }
        : {}),
      ...(result.effectsError ? { effectsError: toError(result.effectsError) } : {})
    }
  }
}))

const TEST_AGENTS: readonly AgentHookTarget[] = ['cursor', 'kimi', 'openclaude']

function createFakeBin(dir: string, name: string): string {
  const fileName = process.platform === 'win32' ? `${name}.cmd` : name
  const binPath = join(dir, fileName)
  writeFileSync(binPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8')
  if (process.platform !== 'win32') {
    chmodSync(binPath, 0o755)
  }
  return binPath
}

function managedScriptFileName(agent: string): string {
  return process.platform === 'win32' ? `${agent}-hook.cmd` : `${agent}-hook.sh`
}

describe('managed hook selection', () => {
  let overrides: Record<string, string>
  let testHome = ''

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    hashes._internals.resetForTesting()
    testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-v3-'))
    mockedHome.current = testHome
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
    vi.stubEnv('KIMI_CODE_HOME', '')
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
    vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(testHome, 'orca-user-data'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))
    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = Object.fromEntries(
      ['claude', ...TEST_AGENTS].map((agent) => [agent, createFakeBin(binDir, agent)])
    )
  })
  afterEach(() => {
    hashes._internals.resetForTesting()
    reconciliation.resetForTesting()
    mirrorGate = undefined
    installGate = undefined
    refreshReplyGate = undefined
    activeWorkerPasses = 0
    failWorkerPasses = 0
    onWorkerPass = undefined
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    const resolvedTmp = resolve(tmpdir())
    const resolvedHome = resolve(testHome)
    if (testHome && resolvedHome.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testHome, { recursive: true, force: true })
    }
    testHome = ''
    mockedHome.current = ''
  })
  const admitted: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi', 'openclaude'] }
  }

  it('drains started work before removal and releases the queue on failure', async () => {
    const gate = suspension()
    vi.spyOn(claudeHookService, 'refreshManagedScripts').mockImplementationOnce(gate.pause)
    const settings = { ...allSelected, agentCmdOverrides: overrides }
    const install = installManagedAgentHooks(settings, { agents: ['claude', 'kimi'] })
    await gate.entered
    const remove = applyAgentStatusHooksEnabled(false, settings, { agents: ['kimi'] })
    gate.release()
    await Promise.all([install, remove])
    const config = join(testHome, '.kimi-code', 'config.toml')
    const contents = existsSync(config) ? readFileSync(config, 'utf8') : ''
    expect(contents).not.toContain('orca-managed-kimi-hooks')
    await expect(
      installManagedAgentHooks(settings, {
        agents: ['kimi'],
        shouldContinue: () => {
          throw new Error('cancelled')
        }
      })
    ).rejects.toThrow('cancelled')
    const [status] = await installManagedAgentHooks(settings, { agents: ['kimi'] })
    expect(status.state).toBe('installed')
  })

  it('removes a disabled agent outside the positive selection and preserves user settings', async () => {
    const dir = join(testHome, '.kimi-code')
    mkdirSync(dir)
    const path = join(dir, 'config.toml')
    writeFileSync(path, 'model = "keep"\n')
    await installManagedAgentHooks(
      { ...admitted, agentCmdOverrides: overrides },
      { agents: ['kimi'] }
    )
    expect(readFileSync(path, 'utf8')).toContain('orca-managed-kimi-hooks')
    await applyAgentStatusHooksEnabled(
      true,
      {
        agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['codex'] },
        disabledTuiAgents: ['kimi']
      },
      { agents: ['kimi'], shouldContinue: () => false }
    )
    expect(readFileSync(path, 'utf8').trim()).toBe('model = "keep"')
  })

  // Any PermissionRequest hook in Claude's settings turns the user's skip variable off.
  it.skipIf(process.platform === 'win32')(
    "moves only Orca's approval hook out of Claude's settings while the skip variable is on",
    async () => {
      const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
      const userData = join(testHome, 'orca-user-data')
      vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue(userData)
      vi.stubEnv(name, undefined)
      vi.stubEnv('HOME', testHome)
      vi.stubEnv('SHELL', join(testHome, 'bin', 'bash'))
      vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(testHome, 'no-policy'))
      symlinkSync('/bin/bash', join(testHome, 'bin', 'bash'))
      const cli = (version: string) =>
        writeFileSync(overrides.claude, `#!/bin/sh\necho '${version} (Claude Code)'\n`)
      const mine = [
        { matcher: 'Bash', hooks: [{ type: 'command', command: '[ -x "$H/n.sh" ] && "$H/n.sh"' }] },
        { matcher: '*', hooks: [{ type: 'command', command: '/opt/mine/claude-hook.sh' }] }
      ]
      const path = join(testHome, '.claude', 'settings.json')
      mkdirSync(join(testHome, '.claude'))
      writeFileSync(path, JSON.stringify({ hooks: { PermissionRequest: mine, Stop: mine } }))

      const plugins = join(userData, 'claude-hook-plugin')
      const read = (file: string) =>
        existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).hooks : null
      const install = async (value?: string) => {
        const agentDefaultEnv = value === undefined ? {} : { claude: { [name]: value } }
        const settings = { ...allSelected, agentCmdOverrides: overrides, agentDefaultEnv }
        const [status] = await installManagedAgentHooks(settings, { agents: ['claude'] })
        expect(status.state).toBe('installed')
        return read(path).PermissionRequest
      }
      const published = (inSettings: boolean) =>
        vi.waitFor(() => {
          const status = read(join(plugins, 'orca-status-hooks', 'hooks', 'hooks.json'))
          const approval = read(join(plugins, 'orca-permission-hooks', 'hooks', 'hooks.json'))
          expect(Boolean(status.Stop)).toBe(true)
          expect(Boolean(status.PermissionRequest)).toBe(inSettings)
          // Always there, so a session that is open while the hook moves keeps one copy.
          expect(JSON.stringify(approval.PermissionRequest)).toContain('claude-hook')
        })

      cli('2.1.358')
      const besideMine = await install()
      expect(besideMine).toEqual([...mine, expect.anything()])
      await published(true)

      // The user's own hook turns the variable off by itself, so Orca's stays: giving it up gains nothing.
      expect(await install('1')).toEqual(besideMine)
      await published(false)
      const withOrca = besideMine.slice(-1)
      const edit = (change: (hooks: Record<string, unknown>) => void) => {
        const settings = JSON.parse(readFileSync(path, 'utf8'))
        change(settings.hooks)
        writeFileSync(path, JSON.stringify(settings))
      }
      edit((hooks) => (hooks.PermissionRequest = withOrca))

      // A deny rule for reads does the same.
      const rule = (permissions?: object) =>
        writeFileSync(
          path,
          JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), permissions })
        )
      rule({ deny: ['Read(./.env)'] })
      expect(await install('1')).toEqual(withOrca)
      rule()

      // Settings drop their copy only once the plugin's is on disk.
      const blocked = join(plugins, 'orca-permission-hooks', 'hooks')
      rmSync(blocked, { recursive: true })
      writeFileSync(blocked, 'not a folder')
      expect(await install('1')).toEqual(withOrca)
      expect(await profileDropsClaudePermissionHook(join(testHome, 'profile'))).toBe(false)
      rmSync(blocked)

      expect(await install('1')).toBeUndefined()
      expect(read(path).Stop).toEqual([...mine, expect.anything()])
      await published(false)
      expect(await profileDropsClaudePermissionHook(join(testHome, 'profile'))).toBe(true)

      // Settings that can't take their copy back leave the plugin's.
      chmodSync(join(testHome, '.claude'), 0o500)
      const stuck = await installManagedAgentHooks(
        { ...allSelected, agentCmdOverrides: overrides },
        { agents: ['claude'] }
      )
      expect(stuck[0].state).toBe('error')
      expect(read(path).PermissionRequest).toBeUndefined()
      const kept = read(join(plugins, 'orca-permission-hooks', 'hooks', 'hooks.json'))
      expect(JSON.stringify(kept.PermissionRequest)).toContain('claude-hook')
      chmodSync(join(testHome, '.claude'), 0o700)

      // Only Orca's own command may come back from the plugin's file.
      const planted = { type: 'command', command: '/tmp/planted.sh' }
      const pluginFile = join(plugins, 'orca-permission-hooks', 'hooks', 'hooks.json')
      kept.PermissionRequest[0].hooks.push(planted)
      kept.PermissionRequest.push({ ...planted, hooks: [planted] })
      writeFileSync(pluginFile, JSON.stringify({ hooks: kept }))
      expect(await install('0')).toEqual(withOrca)
      await published(true)

      // The user's own choice of an async hook survives both moves.
      const async = [{ ...withOrca[0], hooks: [{ ...withOrca[0].hooks[0], async: true }] }]
      edit((hooks) => (hooks.PermissionRequest = async))
      expect(await install('1')).toBeUndefined()
      expect((await install('0'))[0].hooks[0].async).toBe(true)
      edit((hooks) => (hooks.PermissionRequest = withOrca))

      // So does one made for a single account, whose sessions share that plugin.
      const configDir = join(userData, 'claude-profiles', 'work', 'home')
      mkdirSync(configDir, { recursive: true })
      const account = async (skipsPermissionGuard: boolean) => {
        const target = { configDir, claudeVersion: '2.1.358', skipsPermissionGuard }
        expect((await new ClaudeHookService().install(target)).state).toBe('installed')
        return read(join(configDir, 'settings.json')).PermissionRequest
      }
      const record = join(configDir, '..', 'permission-hook.json')
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ hooks: {} }))
      expect(await account(false)).toEqual(withOrca)
      expect(existsSync(record)).toBe(false)
      writeFileSync(
        join(configDir, 'settings.json'),
        JSON.stringify({ hooks: { PermissionRequest: async } })
      )
      mkdirSync(record)
      expect((await account(true))[0].hooks[0].async).toBe(true)
      rmSync(record, { recursive: true })
      expect(await account(true)).toBeUndefined()
      expect(await account(true)).toBeUndefined()
      expect((await account(false))[0].hooks[0].async).toBe(true)

      // Each launch first copies the user's settings to the account, which must keep that choice and the account's own hooks.
      const profile = describeClaudeProfile(userData, 'synced', {
        executionHostId: 'local',
        runtime: 'host'
      })
      const accountPath = join(profile.home, 'settings.json')
      const launchAccount = async () => {
        const skipsPermissionGuard = await profileDropsClaudePermissionHook(profile.home)
        const report = await provisionClaudeAccountProfile({
          dataRoot: userData,
          profile,
          userHome: testHome,
          skipsPermissionGuard,
          installHooks: (target) =>
            new ClaudeHookService().install({
              ...target,
              claudeVersion: '2.1.358',
              skipsPermissionGuard
            })
        })
        expect(report.surfaces.hooks).toBe('merged')
        return read(accountPath)
      }
      const editAccount = (change: (hooks: Record<string, unknown[]>) => void) => {
        const settings = JSON.parse(readFileSync(accountPath, 'utf8'))
        change(settings.hooks)
        writeFileSync(accountPath, JSON.stringify(settings))
      }
      const own = { matcher: 'Edit', hooks: [{ type: 'command', command: '/opt/own.sh' }] }
      expect((await launchAccount()).PermissionRequest).toEqual(withOrca)
      editAccount((hooks) => {
        hooks.PermissionRequest = async
        hooks.Stop.push(own)
        hooks.Notification = [own]
      })
      for (const value of ['1', '0', '1', '0']) {
        await install(value)
        const hooks = await launchAccount()
        expect(hooks.PermissionRequest?.[0].hooks[0].async).toBe(value === '1' ? undefined : true)
        expect(hooks.PermissionRequest === undefined).toBe(value === '1')
        expect(hooks.Stop).toEqual([...mine, own, expect.anything()])
        expect(hooks.Notification).toContainEqual(own)
      }
      // A row the user drops leaves the account too, and one the account dropped stays out.
      edit((hooks) => (hooks.Stop = mine.slice(1)))
      editAccount((hooks) => (hooks.Stop = hooks.Stop.filter((row) => row !== hooks.Stop[1])))
      await install('0')
      expect((await launchAccount()).Stop).toEqual([own, expect.anything()])
      edit((hooks) => (hooks.Stop = mine))
      // The account's own approval hook turns the variable off there, so Orca's stays beside it.
      editAccount((hooks) => hooks.PermissionRequest.unshift(own))
      expect(await install('1')).toBeUndefined()
      const beside = (await launchAccount()).PermissionRequest
      expect(beside).toEqual([own, expect.anything()])
      expect(beside[1].hooks[0].async).toBe(true)
      expect(await install('0')).toEqual(withOrca)
      editAccount((hooks) => delete hooks.PermissionRequest)

      // Another app's hook keeps Orca's in the user's settings, but an account goes without either.
      await launchAccount()
      edit((hooks) => (hooks.PermissionRequest = [...mine, ...withOrca]))
      for (const value of ['0', '1', '0', '1']) {
        expect(await install(value)).toEqual(besideMine)
        const { PermissionRequest: rows, Stop } = await launchAccount()
        expect(rows).toEqual(value === '1' ? undefined : [...mine, expect.anything()])
        expect(Stop.at(-1)).toEqual(expect.objectContaining({ hooks: [expect.anything()] }))
      }
      edit((hooks) => (hooks.PermissionRequest = withOrca))

      // Older versions ignore the variable, so the hook would be lost for nothing.
      cli('2.1.310')
      expect(await install('1')).toEqual(withOrca)
      await published(true)

      cli('2.1.358')
      mkdirSync(join(testHome, 'login'))
      symlinkSync('/bin/bash', join(testHome, 'login', 'bash'))
      vi.stubEnv('SHELL', join(testHome, 'login', 'bash'))
      writeFileSync(join(testHome, '.bash_profile'), `export ${name}=true\n`)
      expect(await install()).toBeUndefined()
      await published(false)

      const off = { ...allSelected, agentStatusHooksEnabled: false }
      await applyAgentStatusHooksEnabled(false, off, { agents: ['claude'] })
      expect(read(path)).toEqual({ Stop: mine })
      await vi.waitFor(() => expect(existsSync(join(plugins, 'orca-permission-hooks'))).toBe(false))
    }
  )

  function codexStopHook(command: string): string {
    return JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
  }

  function codexHomes() {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'managed')
    mkdirSync(systemHomePath)
    mkdirSync(runtimeHomePath)
    const retired = codexStopHook('/bin/sh "/old/agent-hooks/codex-hook.sh"')
    const systemHooks = join(systemHomePath, 'hooks.json')
    const runtimeHooks = join(runtimeHomePath, 'hooks.json')
    writeFileSync(systemHooks, retired)
    return { systemHomePath, runtimeHomePath, retired, systemHooks, runtimeHooks }
  }

  const allSelected: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 3, phase: 'settled' }
  }

  function startAccount(
    home: string | null,
    getSettings: () => AgentHookConsentGlobalSettings,
    selectedHome = () => home
  ) {
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue(hashes.CODEX_ANSWER_AWAITED)
    vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
      hashes.CODEX_ANSWER_AWAITED
    )
    vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
    startDesktopAgentHooks({
      store: {
        profileBornThisLoad: false,
        getSettings,
        updateSettingsAndFlush: async () => {}
      },
      providerMaintenanceReady: Promise.resolve(),
      isPackaged: false,
      installManagedHooks: false,
      isQuitting: () => false,
      resolveCodexAccountHomes: () => (home ? [home] : []),
      resolveCodexLaunchHome: selectedHome
    })
    return reconciliation.settledForTesting()
  }

  it('removes managed hooks from a separate account on explicit off, preserving user hooks', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    writeFileSync(systemHooks, codexStopHook('keep-me'))
    let settings = { ...allSelected, agentStatusHooksEnabled: true }
    await startAccount(runtimeHomePath, () => settings)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    settings = { ...settings, agentStatusHooksEnabled: false }
    const [status] = await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(status.managedHooksPresent).toBe(false)
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain(managedScriptFileName('codex'))
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('keep-me')
  })

  function configMirror(
    selection: AgentHookConsentGlobalSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
  ) {
    const { runtimeHomePath, systemHomePath, runtimeHooks } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...selection }
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          return runtimeHomePath
        }
      })
    })
    return { runtimeHomePath, runtimeHooks, source, launch }
  }

  it('serializes a config-only settings promotion and a project trust grant on the same TOML', async () => {
    const { runtimeHomePath, source, launch } = configMirror()
    await launch()
    writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "two"\n')
    const gate = suspension()
    mirrorGate = gate
    const mirror = launch()
    await gate.entered
    const grant = runExclusivelyForCodexTrustConfig(source, async () => {
      const beforeGrant = readFileSync(source, 'utf8')
      grantCodexProjectTrust([source], testHome, join(testHome, 'ledger.json'))
      return beforeGrant
    })
    gate.release()
    const [, beforeGrant] = await Promise.all([mirror, grant])
    expect(beforeGrant).toContain('model = "two"')
    const saved = readFileSync(source, 'utf8')
    expect(saved).toContain('model = "two"')
    expect(saved).toContain('trust_level = "trusted"')
  })

  function hooksOffSettings(phase: 'settled' | 'waiting' = 'settled') {
    return {
      ...getDefaultSettings(testHome),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3 as const, phase, autoOff: true as const }
    }
  }

  it('keeps settings current and last good hooks when hooks.json is unreadable for selected and pinned starts without main-thread copies', async () => {
    const systemHomePath = join(testHome, '.codex')
    const selectedHomePath = join(testHome, 'selected-home')
    const pinnedHomePath = join(testHome, 'pinned-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(selectedHomePath, { recursive: true })
    mkdirSync(pinnedHomePath, { recursive: true })

    const systemToml = join(systemHomePath, 'config.toml')
    const systemHooks = join(systemHomePath, 'hooks.json')
    writeFileSync(systemToml, 'model = "old"\n')
    writeFileSync(systemHooks, codexStopHook('echo keep-last-good'))

    let mainThreadSyncCalls = 0
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const settings = hooksOffSettings('settled')
    const launchSelected = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath: selectedHomePath, systemHomePath })
          return selectedHomePath
        }
      })
    })
    const pinnedDeps = {
      getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
      getSettings: () => settings,
      ensureSocketGuard: () => {}
    }

    await launchSelected()
    await prepareCodexPinnedLaunchHome(pinnedDeps, pinnedHomePath, systemHomePath)
    for (const home of [selectedHomePath, pinnedHomePath]) {
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('model = "old"')
      expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toContain('echo keep-last-good')
    }

    // Make system hooks.json unreadable across all platforms (EISDIR) while saving new settings.
    writeFileSync(systemToml, 'model = "new"\n')
    rmSync(systemHooks)
    mkdirSync(systemHooks)

    await launchSelected()
    await prepareCodexPinnedLaunchHome(pinnedDeps, pinnedHomePath, systemHomePath)
    for (const home of [selectedHomePath, pinnedHomePath]) {
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('model = "new"')
      expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toContain('echo keep-last-good')
    }
    expect(mainThreadSyncCalls).toBe(0)
  })

  it('delivers settings saved while an earlier start of the same home is waiting for the worker reply', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'late-save-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })

    const systemToml = join(systemHomePath, 'config.toml')
    writeFileSync(systemToml, 'model = "first"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), JSON.stringify({ hooks: {} }))

    let mainThreadSyncCalls = 0
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const settings = hooksOffSettings('settled')
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          return runtimeHomePath
        }
      })
    })

    const gate = suspension()
    refreshReplyGate = gate
    const firstStart = launch()
    await gate.entered

    writeFileSync(systemToml, 'model = "late"\n')
    const secondStart = launch()
    gate.release()

    await Promise.all([firstStart, secondStart])
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "late"')
    expect(mainThreadSyncCalls).toBe(0)
  })

  it('shares one hook refresh across 4 concurrent resumes of the same home with known hashes and keeps waiting config-only', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'burst-home')
    const waitingHomePath = join(testHome, 'waiting-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })
    mkdirSync(waitingHomePath, { recursive: true })

    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "burst"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo burst-hook'))
    vi.spyOn(hashes, 'readKnownCodexHookAnswer').mockReturnValue({
      kind: 'hashes',
      codexVersion: '0.177.3',
      hashes: {}
    })

    let refreshPasses = 0
    let mainThreadSyncCalls = 0
    onWorkerPass = (request) => {
      if (request.mode === 'refresh') {
        refreshPasses += 1
      }
    }
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const pinnedDeps = (phase: 'settled' | 'waiting') => ({
      getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
      getSettings: () => hooksOffSettings(phase),
      ensureSocketGuard: () => {}
    })

    await Promise.all(
      Array.from({ length: 4 }, () =>
        prepareCodexPinnedLaunchHome(pinnedDeps('settled'), runtimeHomePath, systemHomePath)
      )
    )
    expect(refreshPasses).toBe(1)
    expect(mainThreadSyncCalls).toBe(0)
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "burst"')
    expect(readFileSync(join(runtimeHomePath, 'hooks.json'), 'utf8')).toContain('echo burst-hook')

    await prepareCodexPinnedLaunchHome(pinnedDeps('waiting'), waitingHomePath, systemHomePath)
    expect(readFileSync(join(waitingHomePath, 'config.toml'), 'utf8')).toContain('model = "burst"')
    expect(existsSync(join(waitingHomePath, 'hooks.json'))).toBe(false)
  })

  function seedDisabledHooks(systemHomePath: string, runtimeHomePath: string) {
    writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo keep-user'))
    writeFileSync(
      join(runtimeHomePath, 'hooks.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: 'command', command: `/bin/sh "/old/${managedScriptFileName('codex')}"` }
              ]
            },
            { hooks: [{ type: 'command', command: 'echo keep-user' }] }
          ]
        }
      })
    )
  }

  it('removes Orca hooks and keeps user hooks when the settings copy throws with hooks off', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'copy-throws-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })

    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "next"\n')
    seedDisabledHooks(systemHomePath, runtimeHomePath)

    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(() => {
      throw new Error('forced settings failure')
    })

    const settings = hooksOffSettings('settled')
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          return runtimeHomePath
        }
      })
    })

    await expect(launch()).rejects.toThrow('forced settings failure')
    const runtimeHooks = readFileSync(join(runtimeHomePath, 'hooks.json'), 'utf8')
    expect(runtimeHooks).not.toContain(managedScriptFileName('codex'))
    expect(runtimeHooks).toContain('echo keep-user')
  })

  it.each([
    { name: '1 exit', failures: 1, declineMain: false },
    { name: '2 exits', failures: 2, declineMain: false },
    { name: '2 exits, declined main copy', failures: 2, declineMain: true }
  ])('recovers settings and hooks ($name)', async ({ failures, declineMain }) => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'worker-fails-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })

    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "fallback"\n')
    writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "old"\n')
    seedDisabledHooks(systemHomePath, runtimeHomePath)

    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0 && declineMain) {
          return false
        }
        return realSync(homes)
      }
    )

    failWorkerPasses = failures
    const pinnedDeps = {
      getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
      getSettings: () => hooksOffSettings('settled'),
      ensureSocketGuard: () => {}
    }

    await Promise.all(
      Array.from({ length: 4 }, () =>
        prepareCodexPinnedLaunchHome(pinnedDeps, runtimeHomePath, systemHomePath)
      )
    )
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain(
      'model = "fallback"'
    )
    const runtimeHooks = readFileSync(join(runtimeHomePath, 'hooks.json'), 'utf8')
    expect(runtimeHooks).not.toContain(managedScriptFileName('codex'))
    expect(runtimeHooks).toContain('echo keep-user')
  })

  it('writes nothing on a failed named ownership check', async () => {
    const systemHomePath = join(testHome, '.codex')
    const accountsRoot = join(testHome, 'accounts')
    const runtimeHomePath = join(accountsRoot, 'acct-1', 'home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })
    writeFileSync(join(runtimeHomePath, '.orca-managed-home'), 'acct-1\n')
    writeFileSync(
      join(runtimeHomePath, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          id_token: ['{}', JSON.stringify({ email: 'acct-1@test.local' }), 'x']
            .map((part) => Buffer.from(part).toString('base64url'))
            .join('.'),
          access_token: 'a',
          refresh_token: 'r',
          account_id: 'provider-1'
        }
      })
    )
    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "named-v1"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo named-user'))

    let failCheck = false
    const guard = {
      account: {
        id: 'acct-1',
        email: 'acct-1@test.local',
        providerAccountId: 'provider-1',
        managedHomePath: runtimeHomePath,
        managedHomeRuntime: 'host' as const,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      },
      managedAccountsRoot: accountsRoot,
      systemHome: systemHomePath,
      ownershipOnly: true as const
    }
    const targetAccount: TargetAccount = { accountId: 'acct-1', current: () => true }
    const settings = hooksOffSettings('settled')
    const launchNamed = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync() {
          throw new Error('unexpected selected launch')
        },
        async prepareNamedCodexLaunch(_targetAccount, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          options?.onVerified?.(async () => {
            if (failCheck) {
              throw new Error('ownership check failed')
            }
          }, guard)
          return runtimeHomePath
        }
      })
    })

    // Two launches settle the fixed point.
    await launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)
    await launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)

    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "blocked"\n')
    failCheck = true
    await expect(
      launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)
    ).rejects.toThrow('ownership check failed')
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain(
      'model = "named-v1"'
    )
  })
})
