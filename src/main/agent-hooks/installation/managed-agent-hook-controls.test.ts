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
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { CodexHookLaunchPreparation } from '../../codex/hooks/installation/codex-hook-launch-preparation'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import { MANAGED_HOME_MARKER } from '../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { claudeHookService } from '../../claude/hook-service'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import {
  readHookTrustEntries,
  upsertHookTrustEntries
} from '../../codex/trust/toml/config-toml-trust'
import {
  computeCodexTrustKey,
  computeCodexTrustedHash,
  getExplicitHomeCodexHookSourcePath
} from '../../codex/trust/identity/codex-trust-identity'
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
let activeWorkerPasses = 0
let workerModes: Parameters<typeof runCodexHookPassRequest>[0]['mode'][] = []
let workerGuards: Parameters<typeof runCodexHookPassRequest>[0]['guard'][] = []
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
    workerModes.push(request.mode)
    workerGuards.push(request.guard)
    if (request.mode === 'mirror' && mirrorGate) {
      await mirrorGate.pause()
    }
    if (request.mode === 'install' && installGate) {
      await installGate.pause()
    }
    activeWorkerPasses += 1
    try {
      return await runCodexHookPassRequest(request)
    } finally {
      activeWorkerPasses -= 1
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
    activeWorkerPasses = 0
    workerModes = []
    workerGuards = []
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

  it('mirrors settled hooks-off Codex launches off the main thread while keeping user hooks, waiting config-only, named guards, and WSL unchanged', async () => {
    const systemHomePath = join(testHome, '.codex')
    const managedRoot = join(testHome, 'accounts')
    const settledHome = join(managedRoot, 'settled-account')
    const namedHome = join(managedRoot, 'acc-named', 'home')
    const waitingHome = join(managedRoot, 'waiting-account')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(settledHome, { recursive: true })
    mkdirSync(namedHome, { recursive: true })
    mkdirSync(waitingHome, { recursive: true })
    writeFileSync(join(namedHome, MANAGED_HOME_MARKER), 'acc-named')

    const systemHooks = join(systemHomePath, 'hooks.json')
    const systemToml = join(systemHomePath, 'config.toml')
    const hookCommand = 'echo user-hook-v1'
    writeFileSync(systemHooks, codexStopHook(hookCommand))
    writeFileSync(systemToml, 'model = "gpt-5"\n')
    const trustEntry = {
      sourcePath: systemHooks,
      eventLabel: 'stop' as const,
      groupIndex: 0,
      handlerIndex: 0,
      command: hookCommand
    }
    const trustedHash = computeCodexTrustedHash(trustEntry)
    upsertHookTrustEntries(systemToml, [{ ...trustEntry, trustedHash, enabled: true }])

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

    const settledSettings: ReturnType<typeof getDefaultSettings> = {
      ...getDefaultSettings(testHome),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
    }
    const settledLaunch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settledSettings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(target, _env, options) {
          if (target?.runtime !== 'wsl') {
            options?.deferConfigSync?.({ runtimeHomePath: settledHome, systemHomePath })
          }
          return settledHome
        }
      })
    })

    // First and repeated launches with no known hook hashes mirror off-main and keep user hooks.
    expect(await settledLaunch(undefined, undefined, { launchesCodex: true })).toBe(settledHome)
    expect(mainThreadSyncCalls).toBe(0)
    expect(workerModes).toEqual(['mirror', 'refresh'])
    expect(readFileSync(join(settledHome, 'config.toml'), 'utf8')).toContain('model = "gpt-5"')
    expect(readFileSync(join(settledHome, 'hooks.json'), 'utf8')).toContain(hookCommand)
    const runtimeSourcePath = getExplicitHomeCodexHookSourcePath(join(settledHome, 'hooks.json'))
    const runtimeTrustKey = computeCodexTrustKey({
      sourcePath: runtimeSourcePath,
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0
    })
    expect(readHookTrustEntries(join(settledHome, 'config.toml')).get(runtimeTrustKey)).toEqual({
      trustedHash,
      enabled: true
    })

    // Repeated launches also stay off the main thread.
    expect(await settledLaunch(undefined, undefined, { launchesCodex: true })).toBe(settledHome)
    expect(mainThreadSyncCalls).toBe(0)

    // complete() runs exactly once in the no-hashes branch, both with and without a pending mirror.
    const launchPrep = new CodexHookLaunchPreparation()
    let completeWithMirror = 0
    let pending: { runtimeHomePath: string; systemHomePath: string } | null = {
      runtimeHomePath: settledHome,
      systemHomePath
    }
    await launchPrep.refreshRuntimeUserHooksForLaunchPrep(
      settledHome,
      (home) => codexHookService.getStatus(home),
      {
        pendingMirror: () => pending,
        settle: () => {
          pending = null
        },
        run: () => true,
        complete: () => {
          completeWithMirror += 1
        }
      }
    )
    expect(completeWithMirror).toBe(1)

    let completeWithoutMirror = 0
    await launchPrep.refreshRuntimeUserHooksForLaunchPrep(
      settledHome,
      (home) => codexHookService.getStatus(home),
      {
        pendingMirror: () => null,
        settle: () => {},
        run: () => true,
        complete: () => {
          completeWithoutMirror += 1
        }
      }
    )
    expect(completeWithoutMirror).toBe(1)

    // Named-account guard checks still run and guard reaches the worker when hooks are off.
    let verifiedCount = 0
    const namedGuard = {
      account: {
        id: 'acc-named',
        email: 'named@example.test',
        managedHomePath: namedHome,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      },
      managedAccountsRoot: managedRoot,
      systemHome: systemHomePath,
      ownershipOnly: true as const
    }
    workerModes = []
    workerGuards = []
    const namedLaunch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settledSettings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync() {
          return namedHome
        },
        async prepareNamedCodexLaunch(_targetAccount, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath: namedHome, systemHomePath })
          options?.onVerified?.(async () => {
            verifiedCount += 1
          }, namedGuard)
          return namedHome
        }
      })
    })
    expect(
      await namedLaunch(
        undefined,
        undefined,
        { launchesCodex: true },
        { accountId: 'acc-named', current: () => true }
      )
    ).toBe(namedHome)
    expect(verifiedCount).toBeGreaterThan(0)
    expect(workerGuards).toEqual([namedGuard])
    expect(readFileSync(join(namedHome, 'config.toml'), 'utf8')).toContain('model = "gpt-5"')
    expect(readFileSync(join(namedHome, 'hooks.json'), 'utf8')).toContain(hookCommand)

    // Waiting phase stays config-only.
    const waitingLaunch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => ({
        ...getDefaultSettings(testHome),
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
      }),
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath: waitingHome, systemHomePath })
          return waitingHome
        }
      })
    })
    expect(await waitingLaunch(undefined, undefined, { launchesCodex: true })).toBe(waitingHome)
    expect(readFileSync(join(waitingHome, 'config.toml'), 'utf8')).toContain('model = "gpt-5"')
    expect(existsSync(join(waitingHome, 'hooks.json'))).toBe(false)

    // WSL stays on its guest-owned refresh path.
    const wslHome = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
    const wslTarget = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const wslRefresh = vi
      .spyOn(codexHookService, 'refreshRuntimeUserHooksForRuntimeHome')
      .mockReturnValue({
        agent: 'codex',
        state: 'not_installed',
        configPath: `${wslHome}\\hooks.json`,
        managedHooksPresent: false,
        detail: null
      })
    const settledWslLaunch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => ({
        ...getDefaultSettings(testHome),
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'settled' }
      }),
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync() {
          return wslHome
        }
      })
    })
    expect(await settledWslLaunch(wslTarget, undefined, { launchesCodex: true })).toBe(wslHome)
    expect(wslRefresh).toHaveBeenCalledWith(wslHome, wslTarget)
  })

  it('keeps resumed saved-account settings current when hooks.json is unreadable and preserves last good hooks', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'resumed-account')
    const waitingHomePath = join(testHome, 'waiting-resumed-account')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })
    mkdirSync(waitingHomePath, { recursive: true })

    const systemHooks = join(systemHomePath, 'hooks.json')
    const systemToml = join(systemHomePath, 'config.toml')
    const runtimeHooks = join(runtimeHomePath, 'hooks.json')
    const runtimeToml = join(runtimeHomePath, 'config.toml')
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

    let historyCount = 0
    let guardCount = 0
    const deps = {
      getRuntimeHome: () => ({
        prepareAccountHistoryForPinnedHome: async () => {
          historyCount += 1
        }
      }),
      getSettings: (): ReturnType<typeof getDefaultSettings> => ({
        ...getDefaultSettings(testHome),
        agentStatusHooksEnabled: false,
        agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
      }),
      ensureSocketGuard: () => {
        guardCount += 1
      }
    }

    await prepareCodexPinnedLaunchHome(deps, runtimeHomePath, systemHomePath)
    expect(readFileSync(runtimeToml, 'utf8')).toContain('model = "old"')
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('echo keep-last-good')

    // Make system hooks.json unreadable across all platforms (EISDIR) while updating config.toml.
    writeFileSync(systemToml, 'model = "new"\n')
    rmSync(systemHooks)
    mkdirSync(systemHooks)

    await prepareCodexPinnedLaunchHome(deps, runtimeHomePath, systemHomePath)
    expect(readFileSync(runtimeToml, 'utf8')).toContain('model = "new"')
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('echo keep-last-good')
    expect(mainThreadSyncCalls).toBe(0)

    // Once hooks.json is readable again, updated user hooks mirror on the next resume.
    rmSync(systemHooks, { recursive: true })
    writeFileSync(systemHooks, codexStopHook('echo recovered-hook'))
    await prepareCodexPinnedLaunchHome(deps, runtimeHomePath, systemHomePath)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('echo recovered-hook')
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain('echo keep-last-good')
    expect(historyCount).toBe(3)
    expect(guardCount).toBe(3)

    // Waiting phase on a pinned home remains config-only.
    await prepareCodexPinnedLaunchHome(
      {
        ...deps,
        getSettings: (): ReturnType<typeof getDefaultSettings> => ({
          ...getDefaultSettings(testHome),
          agentStatusHooksEnabled: false,
          agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
        })
      },
      waitingHomePath,
      systemHomePath
    )
    expect(readFileSync(join(waitingHomePath, 'config.toml'), 'utf8')).toContain('model = "new"')
    expect(existsSync(join(waitingHomePath, 'hooks.json'))).toBe(false)
  })
})
