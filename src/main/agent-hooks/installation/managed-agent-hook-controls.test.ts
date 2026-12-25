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
import { dirname, join, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { startAgentHookBirthProof } from './agent-hook-birth-proof'
import { readLocalAgentHookFootprint } from './local-agent-hook-footprint'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import { claudeHookService } from '../../claude/hook-service'
import { getManagedScriptPath } from '../../codex/hooks/definitions/codex-hook-definition'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { reconcileRetainedCodexHookHomes } from '../../codex/hooks/installation/retained-codex-hook-state'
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
import {
  reconcileStartupManagedAgentHooks,
  startDesktopAgentHooks
} from './managed-agent-hook-startup'
import {
  _internals as reconciliation,
  reconcileCodexHooksForLaunch
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from './managed-agent-hook-controls'
import { writeHooksJson } from './configuration/hooks-json-write'
import { writeManagedScript } from './scripts/managed-hook-script-write'
import {
  clearManagedAgentHookOutcomes,
  errorStatus,
  recordManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'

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
    if (request.mode === 'mirror' && mirrorGate) {
      await mirrorGate.pause()
    }
    if (request.mode === 'install' && installGate) {
      await installGate.pause()
    }
    return runCodexHookPassRequest(request)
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

  it('restricts script refresh and discovery to the selection while preserving disk evidence', async () => {
    mkdirSync(join(testHome, '.cursor'))
    const cursorConfigPath = join(testHome, '.cursor', 'hooks.json')
    const sentinel = JSON.stringify({
      version: 1,
      hooks: { stop: [{ command: '/stale/.orca/agent-hooks/cursor-hook.sh' }] }
    })
    writeFileSync(cursorConfigPath, sentinel, 'utf8')

    const waiting = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentCmdOverrides: overrides }
    expect(await installManagedAgentHooks(waiting, { agents: TEST_AGENTS })).toEqual([])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.orca'))).toBe(false)

    const live: AgentHookInstallStatus[] = TEST_AGENTS.map((agent) => ({
      agent,
      state: 'not_installed',
      configPath: '',
      managedHooksPresent: false,
      detail: null
    }))
    const resolved = { ...admitted, agentCmdOverrides: overrides }
    recordManagedAgentHookOutcomes([{ ...live[0], state: 'skipped', skipReason: 'cli_not_found' }])
    const installedCursor: AgentHookInstallStatus = {
      ...live[0],
      state: 'installed',
      managedHooksPresent: true
    }
    expect(mergeManagedAgentHookReport([installedCursor], resolved)).toEqual([installedCursor])
    expect(
      mergeManagedAgentHookReport(live, resolved).map((row) => [
        row.agent,
        row.state,
        row.skipReason
      ])
    ).toEqual([
      ['cursor', 'skipped', 'hooks_disabled'],
      ['kimi', 'not_installed', undefined],
      ['openclaude', 'not_installed', undefined]
    ])
    const scriptDir = join(testHome, '.orca', 'agent-hooks')
    mkdirSync(scriptDir, { recursive: true })
    const cursorScript = join(scriptDir, managedScriptFileName('cursor'))
    writeFileSync(cursorScript, 'untouched')
    const installed = await installManagedAgentHooks(resolved, { agents: TEST_AGENTS })
    expect(readFileSync(cursorScript, 'utf8')).toBe('untouched')
    expect(installed.map((r) => [r.agent, r.state])).toEqual([
      ['openclaude', 'installed'],
      ['kimi', 'installed']
    ])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)

    const scriptPath = join(scriptDir, managedScriptFileName('kimi'))
    expect(existsSync(scriptPath)).toBe(true)
    const stale = 'stale managed script'
    writeFileSync(scriptPath, stale, 'utf8')
    await refreshManagedAgentHookScripts(
      { agents: ['kimi'] },
      { ...resolved, agentStatusHooksEnabled: false }
    )
    expect(readFileSync(scriptPath, 'utf8')).toBe(stale)
    await refreshManagedAgentHookScripts({ agents: ['kimi'] }, { agentStatusHooksEnabled: false })
    expect(readFileSync(scriptPath, 'utf8')).not.toBe(stale)
  })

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
  it.each([true, false])(
    'retained homes use live permission only on admitted profiles (%s)',
    async (hasAdmission) => {
      const { runtimeHomePath, runtimeHooks } = codexHomes()
      const other = join(testHome, 'other')
      mkdirSync(other)
      let settings = { ...(hasAdmission ? allSelected : {}), agentStatusHooksEnabled: true }
      const gate = suspension()
      installGate = gate
      const work = reconcileRetainedCodexHookHomes({
        hookService: codexHookService,
        settings,
        getSettings: () => settings,
        runtimeHomePaths: [runtimeHomePath, other]
      })
      await gate.entered
      settings = { ...settings, agentStatusHooksEnabled: false }
      gate.release()
      await work
      if (hasAdmission) {
        expect(existsSync(join(other, 'hooks.json'))).toBe(false)
      } else {
        expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
        expect(readFileSync(join(other, 'hooks.json'), 'utf8')).toContain('codex-hook')
      }
    }
  )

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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports unreadable real hooks when removing from an empty selected account',
    async () => {
      const { runtimeHomePath, systemHooks } = codexHomes()
      await startAccount(runtimeHomePath, () => admitted)
      chmodSync(systemHooks, 0)
      try {
        expect(await codexHookService.remove()).toMatchObject({
          state: 'error',
          failureKind: 'read',
          errorCode: 'EACCES',
          configPath: systemHooks
        })
      } finally {
        chmodSync(systemHooks, 0o600)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    "names the user's own settings file, never Orca's script or staged copy",
    () => {
      const folder = join(testHome, 'dotfiles')
      const link = join(testHome, 'hooks.json')
      mkdirSync(folder)
      writeFileSync(join(folder, 'settings-2026-122115304500.tmp'), '{}')
      symlinkSync(join(folder, 'settings-2026-122115304500.tmp'), link)
      writeFileSync(join(testHome, 'agent-hooks'), '')
      const failed = (write: () => void) => {
        try {
          write()
        } catch (error) {
          return errorStatus('kimi', error)
        }
        throw new Error('expected the write to fail')
      }
      chmodSync(folder, 0o555)
      try {
        expect(failed(() => writeHooksJson(link, { hooks: {} }))).toMatchObject({
          errorCode: 'EACCES',
          configPath: join(folder, 'settings-2026-122115304500.tmp')
        })
        expect(
          failed(() => writeManagedScript(join(testHome, 'agent-hooks', 'kimi-hook.sh'), ''))
        ).toMatchObject({ errorCode: 'EEXIST', configPath: '' })
      } finally {
        chmodSync(folder, 0o755)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports the failed Codex destination only until the next successful edit',
    async () => {
      const home = join(testHome, '.codex')
      mkdirSync(home)
      let settings = admitted
      createFakeBin(join(testHome, 'bin'), 'codex')
      await startAccount(null, () => settings)
      settings = allSelected
      const denied = {
        state: 'error',
        errorCode: 'EACCES',
        detail: expect.stringContaining('EACCES')
      }
      try {
        chmodSync(home, 0o555)
        expect(await codexHookService.reconcileHooks()).toMatchObject({
          ...denied,
          configPath: join(home, 'config.toml')
        })
        chmodSync(home, 0o755)
        expect((await codexHookService.reconcileHooks()).state).toBe('installed')
        const script = getManagedScriptPath()
        writeFileSync(script, 'stale')
        chmodSync(dirname(script), 0o555)
        try {
          expect(await codexHookService.reconcileHooks()).toMatchObject({
            ...denied,
            managedHooksPresent: true,
            configPath: ''
          })
        } finally {
          chmodSync(dirname(script), 0o755)
        }
        expect((await codexHookService.reconcileHooks()).state).toBe('installed')
        rmSync(join(home, 'config.toml'))
        chmodSync(home, 0o555)
        expect(await codexHookService.reconcileHooks()).toMatchObject({
          ...denied,
          managedHooksPresent: true,
          configPath: join(home, 'config.toml')
        })
        expect(await codexHookService.remove()).toMatchObject({
          ...denied,
          managedHooksPresent: true,
          configPath: join(home, 'hooks.json')
        })
        chmodSync(home, 0o755)
        expect((await codexHookService.remove()).state).toBe('not_installed')
      } finally {
        chmodSync(home, 0o755)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'returns a managed account write failure only for the repair that ran',
    async () => {
      const { runtimeHomePath } = codexHomes()
      let settings = admitted
      await startAccount(runtimeHomePath, () => settings)
      settings = allSelected
      try {
        chmodSync(runtimeHomePath, 0o555)
        expect(await codexHookService.reconcileHooks()).toMatchObject({
          state: 'error',
          errorCode: 'EACCES',
          configPath: join(runtimeHomePath, 'config.toml')
        })
        settings = admitted
        expect((await codexHookService.reconcileHooks()).state).toBe('not_installed')
      } finally {
        chmodSync(runtimeHomePath, 0o755)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a failed repair on the account it ran for after a switch',
    async () => {
      const { runtimeHomePath } = codexHomes()
      let selected = runtimeHomePath
      await startAccount(
        runtimeHomePath,
        () => allSelected,
        () => selected
      )
      expect((await codexHookService.reconcileHooks()).managedHooksPresent).toBe(true)
      const other = join(testHome, 'other-account')
      mkdirSync(other, { mode: 0o555 })
      try {
        const repair = codexHookService.reconcileHooks()
        selected = other
        expect(await repair).toMatchObject({
          state: 'error',
          managedHooksPresent: false,
          configPath: join(other, 'config.toml')
        })
      } finally {
        chmodSync(other, 0o755)
      }
    }
  )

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

  it('strips a relocated managed command from a previously prepared account on Off', async () => {
    const { runtimeHomePath, runtimeHooks, retired } = codexHomes()
    writeFileSync(runtimeHooks, retired)
    const settings = { ...allSelected, agentStatusHooksEnabled: false }
    await startAccount(runtimeHomePath, () => settings)
    await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain('/old/')
  })

  it('does not rewrite the selected account when managed startup finishes after Codex', async () => {
    const { runtimeHomePath, runtimeHooks } = codexHomes()
    const settings = {
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['codex'] },
      agentCmdOverrides: { codex: createFakeBin(join(testHome, 'bin'), 'codex') }
    } satisfies NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
    await startAccount(runtimeHomePath, () => settings)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    const edited = '{"hooks":{}}'
    writeFileSync(runtimeHooks, edited)
    await reconcileStartupManagedAgentHooks({
      getSettings: () => settings,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    expect(readFileSync(runtimeHooks, 'utf8')).toBe(edited)
    await codexHookService.reconcileHooks()
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
  })

  it('finishes a pinned real-home launch while account repair is suspended', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    let settings = admitted
    await startAccount(runtimeHomePath, () => settings)
    settings = allSelected
    const gate = suspension()
    installGate = gate
    const repair = codexHookService.reconcileHooks()
    const launch = reconcileCodexHooksForLaunch()
    try {
      await gate.entered
      expect(await Promise.race([launch.then(() => true), setImmediate(false)])).toBe(true)
    } finally {
      gate.release()
      await Promise.all([repair, launch])
    }
    expect((await repair).managedHooksPresent).toBe(true)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    expect(readFileSync(systemHooks, 'utf8')).not.toContain('/old/')
  })

  it('keeps a real-home launch held and prepares the selected account on enable', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks, retired } = codexHomes()
    let settings = admitted
    const startup = startAccount(runtimeHomePath, () => settings)
    await reconcileCodexHooksForLaunch()
    await startup
    expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
    expect(existsSync(runtimeHooks)).toBe(false)
    settings = allSelected
    await startAccount(runtimeHomePath, () => settings)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
  })

  it('mirrors config and prepares history without changing unselected pinned hooks', async () => {
    const { runtimeHomePath, runtimeHooks, systemHomePath, systemHooks, retired } = codexHomes()
    writeFileSync(runtimeHooks, retired)
    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "pinned"')
    const history = join(runtimeHomePath, 'history')
    await prepareCodexPinnedLaunchHome(
      {
        getSettings: () => ({
          ...getDefaultSettings(testHome),
          agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION
        }),
        getRuntimeHome: () => ({
          async prepareAccountHistoryForPinnedHome(home) {
            writeFileSync(join(home, 'history'), 'ready')
          }
        }),
        ensureSocketGuard: () => {}
      },
      runtimeHomePath,
      systemHomePath
    )
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "pinned"')
    expect(readFileSync(history, 'utf8')).toBe('ready')
    expect(readFileSync(runtimeHooks, 'utf8')).toBe(retired)
    expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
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

  it('finishes the first shell’s managed hooks when the held scan finds an existing marker', async () => {
    const { runtimeHomePath, runtimeHooks, launch } = configMirror({})
    writeFileSync(join(testHome, '.codex', 'hooks.json'), codexStopHook('echo user-stop'))
    mkdirSync(join(testHome, '.grok', 'hooks'), { recursive: true })
    writeFileSync(join(testHome, '.grok', 'hooks', 'orca-status.json'), '{}')
    const gate = Promise.withResolvers<void>()
    const proof = startAgentHookBirthProof(
      { profileBornThisLoad: true, updateSettingsAndFlush: async () => {} },
      {
        rootTrace: 'absent',
        readFootprint: async () => {
          await gate.promise
          return readLocalAgentHookFootprint({ homeDir: testHome })
        }
      }
    )
    try {
      expect(await launch()).toBe(runtimeHomePath)
      expect(existsSync(runtimeHooks)).toBe(false)
    } finally {
      gate.resolve()
      await proof
    }
    await vi.waitFor(() => {
      const hooks = readFileSync(runtimeHooks, 'utf8')
      expect(hooks).toContain('echo user-stop')
      expect(hooks).toContain(managedScriptFileName('codex'))
    })
  })

  it('mirrors and reuses unselected account config without a managed script', async () => {
    const { runtimeHomePath, runtimeHooks, source, launch } = configMirror()
    await launch()
    await launch()
    expect(await codexHookService.isConfigPreparationCurrent(runtimeHomePath)).toBe(true)
    writeFileSync(source, 'model = "two"\n')
    expect(await codexHookService.isConfigPreparationCurrent(runtimeHomePath)).toBe(false)
    await launch()
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "two"')
    expect(existsSync(runtimeHooks)).toBe(false)
  })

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

  it('mirrors user Codex hooks on a Chat profile, keeps waiting profiles config-only, and leaves WSL unchanged', async () => {
    const systemHomePath = join(testHome, '.codex')
    const chatHome = join(testHome, 'chat-account')
    const waitingHome = join(testHome, 'waiting-account')
    mkdirSync(systemHomePath)
    mkdirSync(chatHome)
    mkdirSync(waitingHome)
    const systemHooks = join(systemHomePath, 'hooks.json')
    const systemToml = join(systemHomePath, 'config.toml')

    const makeLaunch = (
      runtimeHomePath: string,
      overrides: Partial<ReturnType<typeof getDefaultSettings>>
    ) => {
      const settings = { ...getDefaultSettings(testHome), ...overrides }
      return createCodexRuntimeHomeLaunchPreparation({
        getSettings: () => settings,
        getRuntimeHome: () => ({
          async prepareForCodexLaunchAsync(target, _env, options) {
            if (target?.runtime !== 'wsl') {
              options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
            }
            return runtimeHomePath
          }
        })
      })
    }
    const setSystemUserHook = (command: string) => {
      const hooksJson = codexStopHook(command)
      writeFileSync(systemHooks, hooksJson)
      writeFileSync(systemToml, 'model = "gpt-5"\n')
      const entry = {
        sourcePath: systemHooks,
        eventLabel: 'stop' as const,
        groupIndex: 0,
        handlerIndex: 0,
        command
      }
      const trustedHash = computeCodexTrustedHash(entry)
      upsertHookTrustEntries(systemToml, [{ ...entry, trustedHash, enabled: true }])
      return trustedHash
    }
    const trustForHome = (home: string) => {
      const sourcePath = getExplicitHomeCodexHookSourcePath(join(home, 'hooks.json'))
      const entries = readHookTrustEntries(join(home, 'config.toml'))
      const key = computeCodexTrustKey({
        sourcePath,
        eventLabel: 'stop',
        groupIndex: 0,
        handlerIndex: 0
      })
      return { entries, entry: entries.get(key) }
    }

    const chatLaunch = makeLaunch(chatHome, {
      agentDefaultSurface: 'chat',
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
    })
    const v1 = setSystemUserHook('echo user-hook-v1')
    expect(await chatLaunch(undefined, undefined, { launchesCodex: true })).toBe(chatHome)
    expect(readFileSync(join(chatHome, 'hooks.json'), 'utf8')).toContain('echo user-hook-v1')
    expect(readFileSync(join(chatHome, 'hooks.json'), 'utf8')).not.toContain(
      managedScriptFileName('codex')
    )
    expect(existsSync(getManagedScriptPath())).toBe(false)
    expect(trustForHome(chatHome).entry).toEqual({ trustedHash: v1, enabled: true })

    const v2 = setSystemUserHook('echo user-hook-v2')
    await chatLaunch(undefined, undefined, { launchesCodex: true })
    expect(readFileSync(join(chatHome, 'hooks.json'), 'utf8')).toContain('echo user-hook-v2')
    expect(readFileSync(join(chatHome, 'hooks.json'), 'utf8')).not.toContain('echo user-hook-v1')
    expect(trustForHome(chatHome).entry).toEqual({ trustedHash: v2, enabled: true })

    // Undecided profiles stay config-only while hooks are still pending choice.
    const waitingLaunch = makeLaunch(waitingHome, {
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
    })
    expect(await waitingLaunch(undefined, undefined, { launchesCodex: true })).toBe(waitingHome)
    expect(readFileSync(join(waitingHome, 'config.toml'), 'utf8')).toContain('model = "gpt-5"')
    expect(existsSync(join(waitingHome, 'hooks.json'))).toBe(false)

    rmSync(systemHooks)
    writeFileSync(systemToml, 'model = "gpt-5"\n')
    await chatLaunch(undefined, undefined, { launchesCodex: true })
    expect(JSON.parse(readFileSync(join(chatHome, 'hooks.json'), 'utf8'))).toEqual({ hooks: {} })
    expect(trustForHome(chatHome).entries.size).toBe(0)
    expect(existsSync(getManagedScriptPath())).toBe(false)

    // WSL targets still follow the same guest-owned refresh path as older hooks-off profiles.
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
    const settledWslLaunch = makeLaunch(wslHome, {
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3, phase: 'settled' }
    })
    const legacyWslLaunch = makeLaunch(wslHome, { agentStatusHooksEnabled: false })
    expect(await settledWslLaunch(wslTarget, undefined, { launchesCodex: true })).toBe(wslHome)
    expect(await legacyWslLaunch(wslTarget, undefined, { launchesCodex: true })).toBe(wslHome)
    expect(wslRefresh.mock.calls).toEqual([
      [wslHome, wslTarget],
      [wslHome, wslTarget]
    ])
  })
})
