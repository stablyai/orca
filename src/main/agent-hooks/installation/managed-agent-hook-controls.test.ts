import {
  reconcileManagedAgentHooksForLaunch,
  terminalHookLaunch
} from './managed-agent-hook-launch-reconcile'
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
import { planHermesStartupQuery } from '#shared/agent-launch/startup/hermes-startup-query'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import { ClaudeHookService } from '../../claude/hook-service'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import type { TargetAccount } from '../../runtime/agent-session/launch/structured-agent-account-route'
import { isClaudeApprovalHookRetired } from '../server/program-status/claude-approval-hook-state'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { grantCodexProjectTrust } from '../../codex/trust/project-trust/codex-project-trust-transaction'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { startDesktopAgentHooks } from './managed-agent-hook-startup'
import {
  _internals as reconciliation,
  reconcileCodexHooksForLaunch,
  startCodexHooks
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'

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

it('distinguishes a Codex wrapper separator from a prompt or an unrelated command', () => {
  const settings = () => ({ agentCmdOverrides: { codex: 'runner -- codex' } })
  const parse = (command: string) =>
    terminalHookLaunch('codex', command, {}, undefined, settings)?.agent
  expect(parse('')).toBeUndefined()
  expect(parse('echo -- codex')).toBeUndefined()
  expect(parse('codex --version; echo ready')).toBeUndefined()
  expect(parse('codex --version|cat')).toBeUndefined()
  expect(parse('codex git-credential')).toBeUndefined()
  expect(parse('codex -- git-credential')).toBe('codex')
  expect(parse('codex 3>"agent log" 2>&1')).toBe('codex')
  expect(parse('codex 3>>log exec task')).toBeUndefined()
  expect(parse('codex 3>$(printf log) exec task')).toBeUndefined()
  expect(parse('codex 3>"$(printf log)"')).toBeUndefined()
  expect(parse('codex 2>log --version')).toBeUndefined()
  expect(parse('codex 3>log|cat')).toBeUndefined()
  expect(parse('codex >log')).toBeUndefined()
  expect(parse('codex -- "a; b | c"')).toBe('codex')
  expect(parse('runner -- codex --profile work exec task')).toBeUndefined()
  expect(parse('runner -- codex --profile work -- exec')).toBe('codex')
})

it('recognizes a wrapped Hermes TUI without taking an unrelated shell for one', () => {
  const launch = (command: string) => terminalHookLaunch('hermes', command, {})
  expect(launch('hermes --model chat sessions list')).toBeUndefined()
  expect(launch('hermes chat --query "summarize this"')).toBeUndefined()
  expect(launch('hermes -p dev chat --query-file prompt.txt')).toBeUndefined()
  expect(launch('hermes chat -q ask --format=stream-json --tui')).toBeUndefined()
  expect(launch('hermes -p dev chat --oneshot -q test')).toBeUndefined()
  expect(launch('hermes -z test')).toBeUndefined()
  expect(launch('hermes chat --query "--profile=work" -p dev --tui')?.hermesProfile).toBe('dev')
  expect(launch('hermes --resume sessions --tui')?.agent).toBe('hermes')
  for (const shell of ['posix', 'powershell'] as const) {
    const query = planHermesStartupQuery({
      baseCommand: 'hermes --tui',
      prompt: 'hello',
      shell,
      platform: shell === 'posix' ? 'linux' : 'win32'
    })!
    expect(terminalHookLaunch('hermes', query.command, query.env)?.agent).toBe('hermes')
    expect(terminalHookLaunch('hermes', 'sh -c "echo hi"', query.env)?.agent).toBeUndefined()
  }
})

it('skips background commands without mistaking a prompt or option value for one', () => {
  expect(terminalHookLaunch('claude', 'claude --model sonnet stop job', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop --bg task', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop', {})?.agent).toBe('claude')
  expect(terminalHookLaunch('opencode', 'opencode -p run', {})?.agent).toBe('opencode')
})

it('reads a queued Codex command only in the setup runner that will execute it', () => {
  const { startupCommand, startupEnv } = createSequencedSetupAgentCommands({
    runnerScriptPath: '/work/setup.sh',
    platform: 'posix',
    startupCommand: 'codex',
    launchAgent: 'codex'
  })
  expect(terminalHookLaunch('codex', startupCommand, startupEnv)?.agent).toBe('codex')
  expect(terminalHookLaunch('codex', undefined, startupEnv)?.agent).toBeUndefined()
  expect(terminalHookLaunch('codex', 'codex --version', startupEnv)?.agent).toBeUndefined()
})

it('keeps the agent separator after npm has consumed its own', () => {
  const prefix = 'npm --prefix "work tree" exec'
  const parse = (command: string) => terminalHookLaunch('codex', `${prefix} ${command}`, {})?.agent
  expect(parse('codex')).toBe('codex')
  expect(parse('codex -- exec task')).toBeUndefined()
  expect(parse('-- codex -- exec')).toBe('codex')
  expect(parse('echo -- codex')).toBeUndefined()
})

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
    const settings = { ...allSelected, agentCmdOverrides: overrides }
    const install = installManagedAgentHooks(settings, { agents: ['claude', 'kimi'] })
    const remove = applyAgentStatusHooksEnabled(false, settings, { agents: ['kimi'] })
    const [installed] = await Promise.all([install, remove])
    expect(installed.find((status) => status.agent === 'kimi')?.state).toBe('installed')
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
    "drops only Orca's approval hook while Claude's skip variable is on, and restores it after",
    async () => {
      const name = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'
      vi.stubEnv(name, undefined)
      vi.stubEnv('HOME', testHome)
      vi.stubEnv('SHELL', join(testHome, 'bin', 'bash'))
      symlinkSync('/bin/bash', join(testHome, 'bin', 'bash'))
      const cli = (version: string) =>
        writeFileSync(overrides.claude, `#!/bin/sh\necho '${version} (Claude Code)'\n`)
      const mine = [{ matcher: '*', hooks: [{ type: 'command', command: '/opt/mine/hook.sh' }] }]
      const path = join(testHome, '.claude', 'settings.json')
      mkdirSync(join(testHome, '.claude'))
      writeFileSync(path, JSON.stringify({ hooks: { PermissionRequest: mine, Stop: mine } }))
      const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')).hooks
      const install = async (value?: string) => {
        const agentDefaultEnv = value === undefined ? {} : { claude: { [name]: value } }
        const settings = { ...allSelected, agentCmdOverrides: overrides, agentDefaultEnv }
        const [status] = await installManagedAgentHooks(settings, { agents: ['claude'] })
        expect(status.state).toBe('installed')
        expect(read(path).Stop).toEqual([...mine, expect.anything()])
        return read(path).PermissionRequest
      }

      cli('2.1.358')
      const withOrca = [...mine, expect.anything()]
      expect(await install()).toEqual(withOrca)
      expect(await install('1')).toEqual(mine)
      expect(isClaudeApprovalHookRetired()).toBe(true)
      // A failed version check leaves the hook out, so the terminal reports must still stand in.
      writeFileSync(overrides.claude, '#!/bin/sh\nexit 1\n')
      expect(await install('1')).toEqual(mine)
      expect(isClaudeApprovalHookRetired()).toBe(true)
      cli('2.1.358')
      expect(await install('0')).toEqual(withOrca)
      expect(isClaudeApprovalHookRetired()).toBe(false)

      // An account's settings follow the same rule.
      const configDir = join(testHome, 'account')
      mkdirSync(configDir)
      writeFileSync(join(configDir, 'settings.json'), '{}')
      for (const skipsPermissionGuard of [false, true, false]) {
        await new ClaudeHookService().install({
          configDir,
          claudeVersion: '2.1.358',
          skipsPermissionGuard
        })
        const { PermissionRequest: rows } = read(join(configDir, 'settings.json'))
        expect(rows).toEqual(skipsPermissionGuard ? undefined : [expect.anything()])
      }

      // Older versions ignore the variable, so the hook would be lost for nothing.
      cli('2.1.310')
      expect(await install('1')).toEqual(withOrca)
      expect(isClaudeApprovalHookRetired()).toBe(false)

      // A pane's shell sets it too.
      cli('2.1.358')
      mkdirSync(join(testHome, 'login'))
      symlinkSync('/bin/bash', join(testHome, 'login', 'bash'))
      vi.stubEnv('SHELL', join(testHome, 'login', 'bash'))
      writeFileSync(join(testHome, '.bash_profile'), `export ${name}=true\n`)
      expect(await install()).toEqual(mine)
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

  it('removes managed hooks from an older profile’s separate account, preserving user hooks', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    writeFileSync(systemHooks, codexStopHook('keep-me'))
    let settings = { agentHookAdmission: undefined, agentStatusHooksEnabled: true }
    await startAccount(runtimeHomePath, () => settings)
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getRuntimeHome: () => ({ prepareForCodexLaunchAsync: async () => runtimeHomePath }),
      getSettings: () => ({ ...getDefaultSettings(testHome), ...settings })
    })
    await launch()
    await reconcileManagedAgentHooksForLaunch(
      () => ({ ...settings, agentCmdOverrides: overrides }),
      'kimi'
    )
    expect(readFileSync(join(testHome, '.kimi-code', 'config.toml'), 'utf8')).toContain(
      'orca-managed-kimi-hooks'
    )
    expect(readFileSync(systemHooks, 'utf8')).toBe(codexStopHook('keep-me'))
    expect(JSON.parse(readFileSync(runtimeHooks, 'utf8'))).toEqual(
      JSON.parse(codexStopHook('keep-me'))
    )
    await launch(undefined, undefined, { launchesCodex: true })
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    settings = { ...settings, agentStatusHooksEnabled: false }
    const [status] = await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(status.managedHooksPresent).toBe(false)
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain(managedScriptFileName('codex'))
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('keep-me')
  })

  it('does not write the host Codex mirror when the WSL home is unknown', async () => {
    await startAccount(null, () => allSelected)
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getRuntimeHome: () => ({ prepareForCodexLaunchAsync: async () => null }),
      getSettings: () => ({ ...getDefaultSettings(testHome), ...allSelected })
    })
    await launch({ runtime: 'wsl', wslDistro: 'Ubuntu' }, undefined, { launchesCodex: true })
    expect(existsSync(join(testHome, 'orca-user-data', 'codex-runtime-home', 'home'))).toBe(false)
    expect(existsSync(join(testHome, '.codex', 'hooks.json'))).toBe(false)
  })

  it('a Codex launch waiting for PATH cannot restore hooks across off then on', async () => {
    const { systemHooks } = codexHomes()
    writeFileSync(systemHooks, codexStopHook('echo personal'))
    const ready = Promise.withResolvers<void>()
    let enabled = true
    vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue({
      kind: 'hashes',
      codexVersion: '0.179.0',
      hashes: { stop: `sha256:${'a'.repeat(64)}` }
    })
    startCodexHooks({
      pathReady: ready.promise,
      isEnabled: () => enabled,
      resolveLaunchHome: () => null
    })
    const first = reconcileCodexHooksForLaunch()
    enabled = false
    await applyAgentStatusHooksEnabled(false, allSelected, { agents: ['codex'] })
    enabled = true
    await applyAgentStatusHooksEnabled(true, allSelected, { agents: ['codex'] })
    ready.resolve()
    await first
    await reconciliation.settledForTesting()
    expect(JSON.parse(readFileSync(systemHooks, 'utf8'))).toEqual(
      JSON.parse(codexStopHook('echo personal'))
    )
    await reconcileCodexHooksForLaunch()
    expect(readFileSync(systemHooks, 'utf8')).toContain(managedScriptFileName('codex'))
  })

  it('removes an SSH registration without replacing account-specific hooks with the host defaults', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    writeFileSync(systemHooks, codexStopHook('echo system'))
    const managed = {
      type: 'command',
      command: `/bin/sh "/old/agent-hooks/${managedScriptFileName('codex')}"`
    }
    const user = { hooks: [{ type: 'command', command: 'echo account' }] }
    writeFileSync(runtimeHooks, JSON.stringify({ hooks: { Stop: [{ hooks: [managed] }, user] } }))
    startCodexHooks({
      pathReady: Promise.resolve(),
      isEnabled: () => false,
      isAdmitted: () => true,
      resolveAccountHomes: () => ({ inPlace: [runtimeHomePath] }),
      resolveLaunchHome: () => null
    })

    await applyAgentStatusHooksEnabled(false, allSelected, { agents: ['codex'] })

    expect(JSON.parse(readFileSync(runtimeHooks, 'utf8'))).toEqual({ hooks: { Stop: [user] } })
    expect(readFileSync(systemHooks, 'utf8')).toBe(codexStopHook('echo system'))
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

    await launchSelected(undefined, undefined, { launchesCodex: true })
    await prepareCodexPinnedLaunchHome(pinnedDeps, pinnedHomePath, systemHomePath)
    for (const home of [selectedHomePath, pinnedHomePath]) {
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('model = "old"')
      expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toContain('echo keep-last-good')
    }

    // Make system hooks.json unreadable across all platforms (EISDIR) while saving new settings.
    writeFileSync(systemToml, 'model = "new"\n')
    rmSync(systemHooks)
    mkdirSync(systemHooks)

    await launchSelected(undefined, undefined, { launchesCodex: true })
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
    const firstStart = launch(undefined, undefined, { launchesCodex: true })
    await gate.entered

    writeFileSync(systemToml, 'model = "late"\n')
    const secondStart = launch(undefined, undefined, { launchesCodex: true })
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

    await expect(launch(undefined, undefined, { launchesCodex: true })).rejects.toThrow(
      'forced settings failure'
    )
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
