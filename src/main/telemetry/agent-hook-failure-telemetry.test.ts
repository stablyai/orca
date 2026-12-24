import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { agentHookFailedSchema } from '../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import {
  advanceAgentHookAdmission,
  startAgentHookBirthProof,
  type BirthProofStore
} from '../agent-hooks/installation/agent-hook-birth-proof'
import { setAgentHookFailureSink } from '../agent-hooks/installation/agent-hook-failure-sink'
import { recordManagedHookInstallFailure } from '../agent-hooks/installation/install-telemetry'
import * as cliPresence from '../agent-hooks/installation/local-agent-cli-presence'
import {
  installManagedAgentHooks,
  removeManagedAgentHooks,
  removeManagedAgentHooksAsync
} from '../agent-hooks/installation/managed-agent-hook-controls'
import { clearManagedAgentHookOutcomes } from '../agent-hooks/installation/managed-agent-hook-status-report'
import { claudeHookService } from '../claude/hook-service'
import {
  CodexHookLaunchPreparation,
  type CodexLaunchConfigPreparation
} from '../codex/hooks/installation/codex-hook-launch-preparation'
import * as codexReconcile from '../codex/hooks/reconciliation/codex-hook-reconcile'
import * as codexRealHome from '../codex/hooks/reconciliation/codex-real-home-hook-install'
import * as codexHashLookup from '../codex/trust/hooks/codex-hook-hash-lookup'
import * as codexTrustWorker from '../codex/trust/project-trust/codex-project-trust-worker-client'
import { grokHookService } from '../grok/hook-service'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { Store } from '../persistence/loading-store/store'
import { initTelemetry, setOptIn, shutdownTelemetry } from './client'

type Captured = { event: string; properties: Record<string, unknown> }
type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

const captured: Captured[] = []
const ipcHandlers = new Map<string, IpcHandler>()
const tempDirs: string[] = []
let testHome = ''
const mkTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-hook-fail-'))
  tempDirs.push(dir)
  return dir
}
const events = (name: string) => captured.filter((m) => m.event === name).map((m) => m.properties)
const expectFailed = (...rows: Record<string, string>[]) =>
  expect(events('agent_hook_failed')).toEqual(rows.map((r) => expect.objectContaining(r)))

vi.hoisted(() =>
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
)
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof NodeOs>()), homedir: () => testHome }))
vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    optOut = () => Promise.resolve(void (this.optedOut = true))
    optIn = () => Promise.resolve(void (this.optedOut = false))
    capture = (m: Captured) => void captured.push(m)
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (ch: string, fn: IpcHandler) => ipcHandlers.set(ch, fn) }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.6.0',
    getPath: () => testHome,
    isPackaged: () => false
  }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

async function startStore() {
  const base = getDefaultPersistedState('/home')
  const telemetry = {
    optedIn: true,
    installId: '11111111-1111-4111-8111-111111111111',
    existedBeforeTelemetryRelease: false
  }
  const serializedState = JSON.stringify({ ...base, settings: { ...base.settings, telemetry } })
  const store = new Store({ serializedState, skipLayoutOwnerLoadRepairs: true })
  initTelemetry(store, (start) => void Promise.resolve().then(start))
  await new Promise((r) => setImmediate(r))
  return store
}

beforeEach(() => {
  for (const k of 'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
    ' '
  )) {
    vi.stubEnv(k, '')
  }
  testHome = mkTemp()
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
  vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
  captured.length = 0
  ipcHandlers.clear()
  clearManagedAgentHookOutcomes()
  codexReconcile._internals.resetForTesting()
})
afterEach(async () => {
  codexReconcile._internals.resetForTesting()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await shutdownTelemetry()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('agent_hook_failed', () => {
  it('routes real installer, remover, supersession, throwing sink, Codex, and save failures', async () => {
    const store = await startStore()
    const opts = {
      agents: ['claude'] as const,
      skipCliCheck: true,
      onInstallError: recordManagedHookInstallFailure
    }

    vi.spyOn(claudeHookService, 'install').mockRejectedValueOnce(
      Object.assign(new Error('fail /Users/alice'), { code: 'EACCES' })
    )
    await installManagedAgentHooks(store.getSettings(), opts)
    expect(events('agent_hook_install_failed')).toHaveLength(1)
    expectFailed()

    mkdirSync(join(testHome, '.claude'), { recursive: true })
    writeFileSync(join(testHome, '.claude', 'settings.json'), '{bad json')
    await installManagedAgentHooks(store.getSettings(), opts)
    await installManagedAgentHooks(store.getSettings(), opts)
    expect(events('agent_hook_install_failed')).toHaveLength(1)
    expectFailed({ step: 'setup', agent: 'claude', reason: 'invalid_file' })

    // Distinct failure after choice flipped off mid-install must not count.
    captured.length = 0
    let installWanted = true
    const installStarted = Promise.withResolvers<void>()
    let finishInstall!: (status: ReturnType<typeof claudeHookService.install>) => void
    vi.spyOn(claudeHookService, 'install').mockImplementationOnce(
      () =>
        new Promise((r) => {
          finishInstall = r
          installStarted.resolve()
        }) as unknown as ReturnType<typeof claudeHookService.install>
    )
    const supersededInstall = installManagedAgentHooks(store.getSettings(), {
      ...opts,
      shouldContinue: () => installWanted
    })
    await installStarted.promise
    installWanted = false
    finishInstall({
      agent: 'claude',
      state: 'error',
      configPath: '',
      managedHooksPresent: false,
      errorCode: 'ENOSPC',
      detail: 'full'
    })
    await supersededInstall
    expectFailed()

    vi.spyOn(cliPresence, 'detectLocalManagedAgentCliPresence').mockRejectedValueOnce(
      Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' })
    )
    await installManagedAgentHooks(store.getSettings(), { ...opts, agents: ['claude', 'gemini'] })
    await installManagedAgentHooks({ ...store.getSettings(), disabledTuiAgents: ['claude'] }, opts)
    expectFailed({ step: 'setup', agent: 'none', reason: 'timeout' })

    // Real remover counts while off, skips distinct failure after choice turns back on, and async remover ignores installed peers.
    captured.length = 0
    store.updateSettings({ agentStatusHooksEnabled: false })
    await removeManagedAgentHooks({ agents: ['claude'] })
    expectFailed({ step: 'remove', agent: 'claude', reason: 'invalid_file' })

    captured.length = 0
    const removeStarted = Promise.withResolvers<void>()
    let finishRemove!: (status: ReturnType<typeof claudeHookService.remove>) => void
    vi.spyOn(claudeHookService, 'remove').mockImplementationOnce(
      () =>
        new Promise((r) => {
          finishRemove = r
          removeStarted.resolve()
        }) as unknown as ReturnType<typeof claudeHookService.remove>
    )
    const supersededRemove = removeManagedAgentHooks({ agents: ['claude'] })
    await removeStarted.promise
    store.updateSettings({ agentStatusHooksEnabled: true })
    finishRemove({
      agent: 'claude',
      state: 'error',
      configPath: '',
      managedHooksPresent: false,
      errorCode: 'EACCES',
      detail: 'denied'
    })
    await supersededRemove
    expectFailed()

    vi.spyOn(grokHookService, 'removeAsync')
      .mockResolvedValueOnce({
        agent: 'grok',
        state: 'installed',
        configPath: '',
        managedHooksPresent: true,
        detail: null
      })
      .mockResolvedValueOnce({
        agent: 'grok',
        state: 'error',
        configPath: '',
        managedHooksPresent: false,
        errorCode: 'EACCES',
        detail: 'denied'
      })
    await removeManagedAgentHooksAsync({ agents: ['grok'] })
    expectFailed()
    await removeManagedAgentHooksAsync({ agents: ['grok'] })
    expectFailed({ step: 'remove', agent: 'grok', reason: 'permission' })

    // Real Codex launch-preparation effectsError and reconcile error; mirror error and refused version excluded.
    captured.length = 0
    const prep = new CodexHookLaunchPreparation()
    const managedHome = join(testHome, 'codex-managed')
    mkdirSync(managedHome, { recursive: true })
    vi.spyOn(codexHashLookup, 'resolveCodexHookAnswerForLaunch').mockResolvedValue({
      kind: 'hashes',
      codexVersion: '0.1.0',
      hashes: {}
    })
    vi.spyOn(codexTrustWorker, 'runCodexHookPassOnTrustWorker').mockResolvedValueOnce({
      effectsError: Object.assign(new Error('script denied'), { code: 'EACCES' })
    })
    await expect(prep.installForLaunchPrep(managedHome, true, () => true)).rejects.toThrow(
      'script denied'
    )
    expectFailed({ step: 'setup', agent: 'codex', reason: 'permission' })

    captured.length = 0
    const mirrorErr = Object.assign(new Error('mirror disk full'), { code: 'ENOSPC' })
    let mirrorOutcome: { value: boolean } | { error: Error } | undefined
    const mirrorPrep: CodexLaunchConfigPreparation = {
      pendingMirror: () => ({
        runtimeHomePath: managedHome,
        systemHomePath: join(testHome, '.codex')
      }),
      settle: (res) => void (mirrorOutcome = res),
      run: () => {
        if (mirrorOutcome && 'error' in mirrorOutcome) {
          throw mirrorOutcome.error
        }
        return true
      },
      complete: () => {}
    }
    vi.spyOn(codexTrustWorker, 'runCodexHookPassOnTrustWorker').mockResolvedValueOnce({
      config: { error: mirrorErr }
    })
    await expect(
      prep.installForLaunchPrep(managedHome, true, () => true, mirrorPrep)
    ).rejects.toThrow('mirror disk full')
    expectFailed()

    vi.spyOn(codexHashLookup, 'resolveAppCodexPath').mockResolvedValue('/usr/bin/codex')
    vi.spyOn(codexHashLookup, 'resolveCodexHookAnswer').mockResolvedValueOnce({
      kind: 'refused',
      codexVersion: '0.1.0',
      failure: 'old codex'
    })
    let codexOn = true
    codexReconcile.startCodexHooks({
      pathReady: Promise.resolve(),
      isEnabled: () => codexOn,
      resolveLaunchHome: () => null
    })
    await codexReconcile._internals.settledForTesting()
    expectFailed()

    vi.spyOn(codexHashLookup, 'resolveCodexHookAnswer').mockResolvedValueOnce({
      kind: 'hashes',
      codexVersion: '0.1.0',
      hashes: {}
    })
    vi.spyOn(codexRealHome, 'reconcileRealHomeCodexHookEntries').mockResolvedValueOnce({
      agent: 'codex',
      state: 'error',
      configPath: '',
      managedHooksPresent: false,
      errorCode: 'ENOSPC',
      detail: 'full'
    })
    await codexReconcile.reconcileCodexHooks()
    expectFailed({ step: 'setup', agent: 'codex', reason: 'disk_full' })

    // Birth proof saves report attempt 1 only.
    captured.length = 0
    let attempt = 0
    let admission: Record<string, unknown> = {}
    const birthStore: BirthProofStore = {
      profileBornThisLoad: true,
      getSettings: () => admission,
      getOnboarding: () => ({ closedAt: 1_700_000_000_000 }),
      updateSettings: (u) => void (admission = u),
      updateSettingsAndFlush: async () => {
        throw Object.assign(new Error('save'), { code: ++attempt === 1 ? 'ENOSPC' : 'EACCES' })
      }
    }
    await startAgentHookBirthProof(birthStore, {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      readFootprint: async () => 'absent'
    })
    await advanceAgentHookAdmission(birthStore, 2)
    expectFailed({ step: 'save', agent: 'none', reason: 'disk_full' })

    // Opt-out silences reporting, and a throwing sink never breaks hook setup.
    await setOptIn('settings', false)
    captured.length = 0
    codexOn = true
    vi.spyOn(codexHashLookup, 'resolveCodexHookAnswer').mockResolvedValueOnce({
      kind: 'hashes',
      codexVersion: '0.1.0',
      hashes: {}
    })
    vi.spyOn(codexRealHome, 'reconcileRealHomeCodexHookEntries').mockResolvedValueOnce({
      agent: 'codex',
      state: 'error',
      configPath: '',
      managedHooksPresent: false,
      errorCode: 'ETIMEDOUT',
      detail: 'slow'
    })
    await codexReconcile.reconcileCodexHooks()
    expectFailed()

    setAgentHookFailureSink(() => {
      throw new Error('sink boom')
    })
    await expect(installManagedAgentHooks(store.getSettings(), opts)).resolves.toEqual([
      expect.objectContaining({ agent: 'claude', state: 'error' })
    ])
  })

  it('rejects paths, unknown agents, and renderer IPC forgery', async () => {
    const ok = { step: 'setup', agent: 'opencode', reason: 'changed_meanwhile' }
    expect(agentHookFailedSchema.safeParse(ok).success).toBe(true)
    for (const bad of [
      { ...ok, agent: '/Users/alice/.claude/settings.json' },
      { ...ok, agent: 'unknown-agent' },
      { ...ok, reason: '/tmp/foo' }
    ]) {
      expect(agentHookFailedSchema.safeParse(bad).success).toBe(false)
    }
    registerTelemetryHandlers(await startStore())
    expect(ipcHandlers.get('telemetry:track')!({}, 'agent_hook_failed', ok)).toBe(false)
    expect(captured).toEqual([])
  })
})
