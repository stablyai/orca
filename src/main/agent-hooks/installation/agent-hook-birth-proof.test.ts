import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentHookSettingsForOtherHost,
  parseAgentHookAdmission,
  parseAgentHookRoute,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'
import { applySettingsUpdateSideEffects } from '../../ipc/settings/settings-update-side-effects'
import { Store } from '../../persistence/loading-store/store'
import type { AsyncProfileStateAuthority } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { RuntimeClientSettingsController } from '../../runtime/client/settings/runtime-client-settings'
import { clearHostQuitPending, markHostQuitPending } from '../../startup/quit/host-shutdown-state'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import {
  AGENT_HOME_PROBE_DONE_MARKER,
  adoptLoginShellAgentHomesForBirthProof,
  parseLoginShellAgentHomeProbeResult
} from './agent-home-login-shell'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprint,
  type LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import {
  advanceAgentHookAdmission,
  isHookStartupQuitting,
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  startAgentHookBirthProof
} from './agent-hook-birth-proof'
import { ptyHookSettings } from './agent-hook-host-settings'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'
import {
  desktopOrcaEntryTraceInput,
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers
} from './orca-root-trace'

const hookDispatches = vi.hoisted(
  (): { enabled: boolean; agents?: readonly string[]; hermesHome?: string }[] => []
)
const agentViewReconciles = vi.hoisted((): boolean[] => [])
const startupManagedDispatches = vi.hoisted(() => ({ count: 0 }))

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({
    reconcile: async (settings?: Partial<GlobalSettings>) => {
      agentViewReconciles.push(
        settings?.claudeSubagentNavigationEnabled !== false &&
          settings?.agentStatusHooksEnabled !== false &&
          !settings?.disabledTuiAgents?.includes('claude')
      )
    }
  })
}))
const removed = vi.hoisted((): string[] => [])
vi.mock('./managed-agent-hook-registry', () => ({
  MANAGED_AGENT_HOOK_REMOVERS: [['hermes', () => removed.push('hermes')]]
}))
vi.mock(import('./managed-agent-hook-controls'), (importOriginal) => ({
  applyAgentStatusHooksEnabled: async (enabled, settings, options) => {
    if (enabled && options?.cleanupOnly) {
      const controls = await importOriginal()
      return controls.applyAgentStatusHooksEnabled(enabled, settings, options)
    }
    hookDispatches.push({
      enabled,
      agents: options?.agents,
      hermesHome: settings?.agentDefaultEnv?.hermes?.HERMES_HOME
    })
    return []
  },
  installManagedAgentHooks: async () => {
    startupManagedDispatches.count += 1
    return []
  },
  refreshManagedAgentHookScripts: async () => {}
}))
vi.mock('../../telemetry/client', () => ({ track: () => {} }))
vi.mock('../../i18n/main-i18n', () => ({ setMainUiLanguage: async () => {} }))
vi.mock('../../menu/register-app-menu', () => ({ rebuildAppMenu: () => {} }))
vi.mock('../../tray/system-tray', () => ({ rebuildSystemTrayMenu: () => {} }))
vi.mock('../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootsForRepos: async () => {}
}))
vi.mock('../worktrees/creation/worktree-base-directory-watcher', () => ({
  scheduleCurrentWorktreeBaseDirectoryWatcherSync: () => {}
}))

const tempRoots: string[] = []
const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  removed.length = 0
  hookDispatches.length = 0
  agentViewReconciles.length = 0
  startupManagedDispatches.count = 0
  clearHostQuitPending()
  quitTeardownStartGate.resetForTests()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type ProofOptions = Partial<Parameters<typeof startAgentHookBirthProof>[1]>
type ProveInput = ProofOptions & { saved?: boolean }

function createAsyncTestStore(
  dir: string,
  savedState?: string,
  writeDomains: () => Promise<void> = async () => {}
): Store {
  const noop = async () => {}
  return new Store({
    dataFile: join(dir, 'orca-data.json'),
    skipLayoutOwnerLoadRepairs: true,
    profileStateAuthority: {
      asynchronous: true,
      readSerializedState: () => savedState,
      assertWritable: () => {},
      abort: noop,
      assertCurrentRevision: noop,
      writeSerializedDomains: writeDomains,
      writeSerializedAutomationRuns: noop,
      writeAutomationRunsPatch: noop,
      writeSerializedState: writeDomains,
      writeCompleteSerializedDomains: writeDomains,
      quarantineDatabase: () => {
        throw new Error('unused')
      },
      close: noop
    } satisfies AsyncProfileStateAuthority
  })
}

function gateFirstWrite() {
  const started = Promise.withResolvers<void>()
  const write = Promise.withResolvers<void>()
  return {
    writeDomains: () => {
      started.resolve()
      return write.promise
    },
    started: started.promise,
    release: write.resolve,
    reject: write.reject
  }
}

const startProof = (store: Store, options?: ProofOptions) =>
  startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: async () => 'absent',
    ...options
  })

function holdProof(store: Store) {
  const footprint = Promise.withResolvers<LocalAgentHookFootprint>()
  return {
    proof: startProof(store, { readFootprint: () => footprint.promise }),
    release: footprint.resolve
  }
}

const localFootprint =
  (homeDir: string, env: NodeJS.ProcessEnv = { HOME: homeDir }) =>
  ({ timeoutMs }: LocalAgentHookFootprintOptions) =>
    readLocalAgentHookFootprint({ homeDir, env, platform: 'linux', timeoutMs })

function prove({ saved, readFootprint, ...options }: ProveInput) {
  const store = createAsyncTestStore(makeTempDir('orca-birth-prove-'), saved ? '{}' : undefined)
  let footprintReads = 0
  const proof = startProof(store, {
    waitMs: 50,
    ...options,
    readFootprint: async (input) => {
      footprintReads += 1
      return readFootprint?.(input) ?? 'absent'
    }
  })
  return { proof, store, footprintReads: () => footprintReads }
}

const applyUpdate = (store: Store, patch: Partial<GlobalSettings>) => {
  const before = store.getSettings()
  const result = store.updateSettings(patch)
  return applySettingsUpdateSideEffects({ store, sanitizedArgs: patch, before, result })
}

async function runHeld(
  store: Store,
  run: () => readonly Promise<unknown>[],
  beforeRelease?: () => void
) {
  const held = holdProof(store)
  const pending = run()
  beforeRelease?.()
  held.release('present')
  await Promise.all([held.proof, ...pending])
}

const hermesEnvPatch = (home: string, extra?: Record<string, string>): Partial<GlobalSettings> => ({
  agentDefaultEnv: { hermes: { HERMES_HOME: home, ...extra } }
})

it('records v3 waiting admission only when pristine across Orca roots and local agent folders', async () => {
  const scope = makeTempDir('orca-birth-pristine-')
  const [home, userData] = [join(scope, 'home'), join(scope, 'user-data')]
  mkdirSync(home, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: join(scope, 'xdg-config'),
    XDG_DATA_HOME: join(scope, 'xdg-data')
  }
  const rootTrace = readOrcaRootTrace(
    [userData, ...knownOrcaAccountRoots(home, env)],
    savedOrcaProfileMarkers(userData),
    true
  )
  const store = createAsyncTestStore(scope)
  const proof = startProof(store, { readFootprint: localFootprint(home, env), rootTrace })
  expect(pendingAgentHookBirthProof()).toBe(proof)
  await proof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(store.getSettings().agentHookAdmission).toEqual({
    version: 3,
    phase: 'waiting',
    autoOff: true
  })
})

it('stays legacy and writes nothing when the local footprint reader finds an existing hook', async () => {
  const scope = makeTempDir('orca-birth-hook-present-')
  const home = join(scope, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'orca-agent-status stop' }] }] } })
  )
  const store = createAsyncTestStore(scope)
  await startProof(store, { readFootprint: localFootprint(home) })
  expect(store.getSettings().agentHookAdmission).toBeUndefined()
})

const noWaitCases: readonly (readonly [string, ProveInput])[] = [
  ['a saved profile', { saved: true }],
  ['a build with birth capture dormant', { active: false }],
  ['Electron serve mode', { isServeMode: true }],
  ['an Orca folder that already has content', { rootTrace: 'present' }],
  ['an Orca folder that cannot be read', { rootTrace: 'unknown' }]
]

it.each(noWaitCases)('keeps %s on the default route without waiting or reading', (_name, input) => {
  const { proof, store, footprintReads } = prove(input)
  expect(proof).toBeNull()
  expect(footprintReads()).toBe(0)
  expect(store.getSettings().agentHookAdmission).toBeUndefined()
})

const failClosedCases: readonly (readonly [string, ProveInput])[] = [
  ['an unreadable agent config', { readFootprint: () => Promise.resolve('unknown') }],
  ['a failed read', { readFootprint: () => Promise.reject(new Error('read failed')) }],
  ['a read that never finishes', { readFootprint: () => new Promise(() => {}) }],
  ['a failed login-shell adoption', { adoptLoginShellHomes: () => Promise.resolve(false) }],
  [
    'a login-shell adoption rejection',
    { adoptLoginShellHomes: () => Promise.reject(new Error('shell failed')) }
  ],
  ['a login-shell adoption timeout', { adoptLoginShellHomes: () => new Promise(() => {}) }]
]

it.each(failClosedCases)('records nothing after %s', async (_name, input) => {
  const { proof, store } = prove(input)
  await proof
  expect(store.getSettings().agentHookAdmission).toBeUndefined()
})

it('rejects a late absent result whose scan finished past the monotonic deadline', async () => {
  const { proof, store } = prove({
    waitMs: 20,
    readFootprint: () => {
      const until = performance.now() + 45
      while (performance.now() < until) {
        // Occupy the event loop so the promise continuation runs before the queued timeout timer.
      }
      return Promise.resolve('absent')
    }
  })
  await proof
  expect(store.getSettings().agentHookAdmission).toBeUndefined()
})

it('parses v3 admission phases, ignores old or malformed records, and strips v3 on other hosts and renderer IPC', () => {
  const phases: Extract<AgentHookAdmission, { version: 3 }>['phase'][] = [
    'waiting',
    'awaiting_launch',
    'settled'
  ]
  for (const phase of phases) {
    const admission: AgentHookAdmission = { version: 3, phase }
    expect(parseAgentHookAdmission(admission)).toEqual(admission)
    expect(readAgentHookAdmissionPhase({ agentHookAdmission: admission })).toBe(phase)
    expect(agentHookSettingsForOtherHost({ agentHookAdmission: admission })).toEqual({
      agentHookAdmission: undefined
    })
  }
  for (const invalid of [
    null,
    { version: 3, phase: 'unknown' },
    { version: 1, state: 'candidate' }
  ]) {
    expect(parseAgentHookAdmission(invalid)).toBeUndefined()
    expect(parseAgentHookRoute({ agentHookAdmission: invalid })).toEqual({})
  }
  expect(parseAgentHookAdmission({ version: 2, state: 'new' })).toBeUndefined()
  expect(
    sanitizeRendererSettingsUpdate({
      agentHookAdmission: { version: 3, phase: 'settled' },
      theme: 'dark'
    })
  ).toEqual({ theme: 'dark' })
})

it('keeps startup off until a durable decision even on known, indeterminate, and finalized failures', async () => {
  const dir = makeTempDir('orca-birth-durable-')
  expect(
    new Store({
      dataFile: join(dir, 'imported.json'),
      serializedState: JSON.stringify({}),
      skipLayoutOwnerLoadRepairs: true
    }).profileBornThisLoad
  ).toBe(false)

  for (const error of [
    undefined,
    new Error('disk full'),
    new ProfileStateWriterError('uncertain-write', 'write outcome uncertain', 'indeterminate')
  ]) {
    const gate = gateFirstWrite()
    const store = createAsyncTestStore(dir, undefined, gate.writeDomains)
    expect(store.profileBornThisLoad).toBe(true)
    const observed: (AgentHookAdmission | undefined)[] = []
    const proof = startProof(store)
    runAfterAgentHookBirthProof(proof, () => {
      observed.push(store.getSettings().agentHookAdmission)
    })
    await gate.started
    expect(observed).toEqual([])
    if (error) {
      gate.reject(error)
    } else {
      gate.release()
    }
    await proof
    const expected = { version: 3, phase: 'waiting', autoOff: true }
    expect(observed).toEqual([expected])
    expect(store.getSettings().agentHookAdmission).toEqual(expected)
  }

  const presetStore = createAsyncTestStore(dir)
  presetStore.updateSettings({ agentHookAdmission: { version: 3, phase: 'awaiting_launch' } })
  await startProof(presetStore)
  expect(presetStore.getSettings().agentHookAdmission).toEqual({
    version: 3,
    phase: 'awaiting_launch'
  })

  const quittingStore = createAsyncTestStore(dir)
  const frozen = holdProof(quittingStore)
  await quittingStore.freezeWritesAsync()
  expect(isHookStartupQuitting(quittingStore)).toBe(true)
  frozen.release('absent')
  await frozen.proof
  expect(quittingStore.getSettings().agentHookAdmission).toBeUndefined()

  // Committed quit while an earlier profile write is queued blocks admission inside shouldUpdate.
  const queueGate = gateFirstWrite()
  const queuedStore = createAsyncTestStore(dir, undefined, queueGate.writeDomains)
  const priorFlush = queuedStore.updateSettingsAndFlush({ theme: 'dark' })
  await queueGate.started
  const committed = holdProof(queuedStore)
  runAfterAgentHookBirthProof(committed.proof, () =>
    reconcileStartupManagedAgentHooks({
      getSettings: () => queuedStore.getSettings(),
      isQuitting: () => isHookStartupQuitting(queuedStore),
      shouldHydrateShellPath: false
    })
  )
  committed.release('absent')
  await new Promise((resolve) => setImmediate(resolve))
  quitTeardownStartGate.tryStart({ preventDefault: () => {} })
  queueGate.release()
  await Promise.all([priorFlush, committed.proof])
  await new Promise((resolve) => setImmediate(resolve))
  expect(queuedStore.getSettings().agentHookAdmission).toBeUndefined()
  expect(startupManagedDispatches.count).toBe(0)
})

it('drops superseded hook directions held behind birth proof, preserves repairs, and honors committed vs vetoable quit', async () => {
  const store = createAsyncTestStore(makeTempDir('orca-birth-settings-race-'))
  const { proof, release } = holdProof(store)
  await applyUpdate(store, { uiLanguage: 'de' })
  expect(hookDispatches).toEqual([])
  const updates = [false, true].map((agentStatusHooksEnabled) =>
    applyUpdate(store, { agentStatusHooksEnabled })
  )
  release('present')
  await Promise.all([proof, ...updates])
  expect(hookDispatches).toEqual([{ enabled: true, agents: undefined, hermesHome: undefined }])

  const controller = new RuntimeClientSettingsController(store)
  const enable = () => [
    applyUpdate(store, { agentStatusHooksEnabled: true }),
    controller.update({ agentStatusHooksEnabled: true })
  ]
  hookDispatches.length = 0
  agentViewReconciles.length = 0
  markHostQuitPending()
  expect(isHookStartupQuitting(store)).toBe(false)
  await runHeld(store, enable)
  clearHostQuitPending()
  expect(hookDispatches).toHaveLength(2)
  expect(agentViewReconciles).toEqual([true, true])

  hookDispatches.length = 0
  agentViewReconciles.length = 0
  await runHeld(store, enable, () => quitTeardownStartGate.tryStart({ preventDefault: () => {} }))
  expect(hookDispatches).toEqual([])
  expect(agentViewReconciles).toEqual([])

  const disable: Partial<GlobalSettings> = { disabledTuiAgents: ['hermes'] }
  const off = { agentStatusHooksEnabled: false }
  for (const update of [
    (patch: Partial<GlobalSettings>) => applyUpdate(store, patch),
    (patch: Partial<GlobalSettings>) => controller.update(patch)
  ]) {
    store.updateSettings({ disabledTuiAgents: [], agentStatusHooksEnabled: true })
    await runHeld(store, () => [update(disable)])
    await runHeld(store, () => [update(off)])
  }
  expect(removed).toEqual(['hermes', 'hermes'])
  expect(hookDispatches.map((entry) => entry.enabled)).toEqual([false, false])
  expect(agentViewReconciles).toEqual([false, false])
})

it('keeps and coalesces held Hermes plugin repairs across IPC and runtime settings updates', async () => {
  const dir = makeTempDir('orca-birth-hermes-env-')
  const store = createAsyncTestStore(dir)
  const [homeB, homeC] = [join(dir, 'hermes-b'), join(dir, 'hermes-c')]

  await runHeld(store, () => [
    applyUpdate(store, hermesEnvPatch(homeB)),
    applyUpdate(store, hermesEnvPatch(homeC)),
    applyUpdate(store, hermesEnvPatch(homeB)),
    applyUpdate(store, hermesEnvPatch(homeB, { UNRELATED_VAR: '1' }))
  ])
  expect(hookDispatches).toEqual([{ enabled: true, agents: ['hermes'], hermesHome: homeB }])

  hookDispatches.length = 0
  const controller = new RuntimeClientSettingsController(store)
  await runHeld(store, () => [
    controller.update(hermesEnvPatch(join(dir, 'hermes-a'))),
    controller.update(hermesEnvPatch(homeC))
  ])
  expect(hookDispatches).toEqual([{ enabled: true, agents: ['hermes'], hermesHome: homeC }])
})

it('repairs a queued durable Hermes home change after the held repair dispatched', async () => {
  const dir = makeTempDir('orca-birth-queued-')
  const gate = gateFirstWrite()
  const store = createAsyncTestStore(dir, undefined, gate.writeDomains)
  const controller = new RuntimeClientSettingsController(store)
  const held = holdProof(store)
  const first = controller.update(hermesEnvPatch(join(dir, 'B')))
  const blocked = store.updateSettingsAndFlush({ theme: 'dark' })
  await gate.started
  const value = join(dir, 'D')
  const queued = controller.mutateAgentLaunch({
    type: 'environment-set',
    agent: 'hermes',
    name: 'HERMES_HOME',
    value
  })
  held.release('present')
  await first
  gate.release()
  await Promise.all([blocked, queued])
  await controller['reconciliationTail']
  expect(hookDispatches.map((entry) => entry.hermesHome)).toEqual([join(dir, 'B'), value])
})

it('parses login-shell printenv results and requires the completion marker while rejecting stderr, CR, errors, or truncation', () => {
  const m = AGENT_HOME_PROBE_DONE_MARKER
  type ProbeOverrides = Partial<Parameters<typeof parseLoginShellAgentHomeProbeResult>[0]>
  const parse = (o: ProbeOverrides) =>
    parseLoginShellAgentHomeProbeResult({
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false,
      ...o
    })
  expect(parse({ code: 1, stdout: m })).toEqual({ status: 'unset' })
  expect(parse({ stdout: `/custom/grok/\n${m}` })).toEqual({ status: 'set', value: '/custom/grok' })
  expect(parse({ stdout: `\n${m}` })).toEqual({ status: 'unset' })
  const invalid: ProbeOverrides[] = [
    { stdout: '/custom/grok\n' },
    { stdout: `/custom/grok\n${m}`, stderr: 'profile error\n' },
    { stdout: `/custom/grok${m}` },
    { stdout: `/custom/grok\r\n${m}` },
    { code: 1, stdout: `motd\n${m}` },
    { code: 2, stdout: m },
    { stdout: `/custom/grok\n${m}`, outputTruncated: true },
    { code: null, signal: 'SIGTERM', stdout: m },
    { stdout: `/custom/grok\n${m}`, timedOut: true }
  ]
  for (const bad of invalid) {
    expect(parse(bad)).toEqual({ status: 'unknown' })
  }
})

it.skipIf(process.platform === 'win32')(
  'executes printenv under a pipefail login shell, rejects failed startup, preserves explicit homes, and never mutates env after timeout',
  async () => {
    const dir = makeTempDir('orca-birth-shell-')
    const shell = join(dir, 'shell')
    const stubShell = (body: string) => {
      writeFileSync(shell, body, { mode: 0o755 })
      vi.stubEnv('SHELL', shell)
    }

    stubShell(
      '#!/usr/bin/env bash\nset -euo pipefail\nexport GROK_HOME="/from/login/grok"\nunset KIRO_HOME\neval "$2"\n'
    )
    const adoptedEnv: NodeJS.ProcessEnv = { KIRO_HOME: '/explicit/kiro' }
    expect(await adoptLoginShellAgentHomesForBirthProof(adoptedEnv, { timeoutMs: 500 })).toBe(true)
    expect(adoptedEnv).toEqual({ GROK_HOME: '/from/login/grok', KIRO_HOME: '/explicit/kiro' })
    const bothEnv: NodeJS.ProcessEnv = {}
    expect(await adoptLoginShellAgentHomesForBirthProof(bothEnv, { timeoutMs: 500 })).toBe(true)
    expect(bothEnv).toEqual({ GROK_HOME: '/from/login/grok' })

    stubShell('#!/usr/bin/env bash\nset -e\nfalse\neval "$2"\n')
    expect(await adoptLoginShellAgentHomesForBirthProof({}, { timeoutMs: 500 })).toBe(false)

    stubShell('#!/bin/sh\nsleep 2\necho /should-not-be-adopted\n')
    const timedOutEnv: NodeJS.ProcessEnv = {}
    const { proof, store, footprintReads } = prove({
      waitMs: 40,
      adoptLoginShellHomes: (options) =>
        adoptLoginShellAgentHomesForBirthProof(timedOutEnv, options)
    })
    await proof
    expect(timedOutEnv.GROK_HOME).toBeUndefined()
    expect(footprintReads()).toBe(1)
    expect(store.getSettings().agentHookAdmission).toBeUndefined()
  }
)

it('treats every Orca data root, inherited custom root, SQLite-only entry, and saved-profile marker as a trace', () => {
  const base = makeTempDir('orca-root-traces-')
  const traceFiles = [
    'user-data/orca-profile-index.json',
    'user-data/orca-profile-index.json.bak',
    'user-data/orca-data.json',
    'user-data/orca-profile-state.sqlite',
    'home/.orca/marker',
    'home/.orca-remote/marker',
    'home/.config/orca/x',
    'home/.local/share/Orca/x',
    'home/Library/Application Support/orca-dev/x',
    'xdg-cfg/orca-dev-wt/x',
    'xdg-data/orca/x',
    'custom-A/orca-profile-index.json',
    'custom-legacy/orca-profile-index.json'
  ]
  const env = {
    XDG_CONFIG_HOME: join(base, 'xdg-cfg'),
    XDG_DATA_HOME: join(base, 'xdg-data'),
    ORCA_USER_DATA_PATH: join(base, 'custom-A'),
    ORCA_USER_DATA: join(base, 'custom-legacy')
  }
  const userData = join(base, 'user-data')
  const roots = [userData, ...knownOrcaAccountRoots(join(base, 'home'), env)]
  const markers = savedOrcaProfileMarkers(userData)
  for (const file of traceFiles) {
    mkdirSync(join(base, dirname(file)), { recursive: true })
  }
  expect(readOrcaRootTrace(roots, markers, true)).toBe('absent')
  for (const relPath of traceFiles) {
    const file = join(base, relPath)
    writeFileSync(file, '')
    expect(readOrcaRootTrace(roots, markers, true), relPath).toBe('present')
    rmSync(file)
  }

  const appData = join(base, 'override', 'app-data')
  const [overrideRoots, overrideMarkers] = desktopOrcaEntryTraceInput(
    { getPath: () => appData, getName: () => 'OrcaCustom' },
    join(base, 'override', 'custom'),
    join(base, 'override', 'home'),
    {}
  )
  expect(readOrcaRootTrace(overrideRoots, overrideMarkers, true)).toBe('absent')
  mkdirSync(join(appData, 'OrcaCustom'), { recursive: true })
  writeFileSync(join(appData, 'OrcaCustom', 'marker'), '')
  expect(readOrcaRootTrace(overrideRoots, overrideMarkers, true)).toBe('present')

  const [winHome, winAppData] = [join(base, 'win', 'user'), join(base, 'win', 'appdata')]
  const winRoots = knownOrcaAccountRoots(
    winHome,
    { APPDATA: winAppData, USERPROFILE: winHome },
    [winAppData],
    'win32'
  )
  expect(readOrcaRootTrace(winRoots, [], false)).toBe('absent')
  mkdirSync(join(winHome, 'AppData', 'Roaming', 'orca'), { recursive: true })
  expect(readOrcaRootTrace(winRoots, [], false)).toBe('present')
})

it('uses the saved choice when setup closes first, and cannot replay a settled Chat decision', async () => {
  const store = createAsyncTestStore(makeTempDir('orca-birth-chat-'))
  const held = holdProof(store)
  store.updateSettings({ agentDefaultSurface: 'chat' })
  store.updateOnboarding({ closedAt: 1 })
  held.release('absent')
  await held.proof
  expect(store.getSettings()).toMatchObject({
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
  })
  store.updateSettings({ agentDefaultSurface: 'terminal' })
  expect(advanceAgentHookAdmission(store)).toBeNull()
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
})

it('rechecks Later during the waiting flush and releases the unchanged CLI choice only once', async () => {
  const gate = gateFirstWrite()
  const store = createAsyncTestStore(makeTempDir('orca-birth-later-'), undefined, gate.writeDomains)
  const proof = startProof(store)
  await gate.started
  store.updateOnboarding({ closedAt: 1 })
  expect(advanceAgentHookAdmission(store)).toBeNull()
  gate.release()
  await proof
  expect(store.getSettings().agentHookAdmission).toEqual({ version: 3, phase: 'awaiting_launch' })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(true)
  expect(advanceAgentHookAdmission(store)).toBeNull()
})

it('holds a restarted waiting profile through a rejected decision and rolls the master back', async () => {
  const gate = gateFirstWrite()
  const store = createAsyncTestStore(makeTempDir('orca-birth-restart-'), '{}', gate.writeDomains)
  store.updateSettings({
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'waiting', autoOff: true }
  })
  store.updateOnboarding({ closedAt: 1 })
  const proof = startProof(store)
  await gate.started
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
  gate.reject(new Error('disk full'))
  await proof
  expect(store.getSettings().agentHookAdmission).toEqual({
    version: 3,
    phase: 'waiting',
    autoOff: true
  })
  expect(store.getSettings().agentStatusHooksEnabled).toBe(false)
})

it.each(['availability', 'combined'])(
  'keeps Pi disabled for launches through a rejected %s edit',
  async (edit) => {
    const gate = gateFirstWrite()
    const store = createAsyncTestStore(makeTempDir('orca-pi-edit-'), '{}', gate.writeDomains)
    store.updateSettings({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['pi'] },
      disabledTuiAgents: ['pi']
    })
    const allowed = () =>
      ptyHookSettings(() => store.getSettings(), false)
        .options()
        .allowLocalHook?.('pi')
    const save = saveAgentHookEdit(store, {
      disabledTuiAgents: [],
      ...(edit === 'combined' && { agentStatusHooksEnabled: true })
    })
    await gate.started
    const duringSave = allowed()
    gate.reject(new Error('disk full'))
    await expect(save).rejects.toThrow('disk full')
    expect(duringSave).toBe(false)
    expect(allowed()).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps login-only homes private when a hook is found there',
  async () => {
    const dir = makeTempDir('orca-birth-existing-')
    vi.stubEnv('HOME', dir)
    vi.stubEnv('XDG_CONFIG_HOME', dir)
    const shell = join(dir, 'shell')
    mkdirSync(join(dir, 'hooks'))
    writeFileSync(join(dir, 'hooks', 'orca-status.json'), '{}')
    writeFileSync(shell, `#!/bin/sh\nexport GROK_HOME="${dir}" KIRO_HOME="${dir}"\neval "$2"\n`, {
      mode: 0o755
    })
    vi.stubEnv('SHELL', shell)
    vi.stubEnv('GROK_HOME', undefined)
    vi.stubEnv('KIRO_HOME', undefined)
    const store = createAsyncTestStore(dir)
    await startAgentHookBirthProof(store, { rootTrace: 'absent' })
    expect(store.getSettings().agentHookAdmission).toBeUndefined()
    expect([process.env.GROK_HOME, process.env.KIRO_HOME]).toEqual([undefined, undefined])
  }
)

it.each(['terminal', 'chat'] as const)(
  'honors %s submitted three seconds into an eight-second check',
  async (agentDefaultSurface) => {
    const store = createAsyncTestStore(makeTempDir('orca-birth-slow-'))
    const footprint = Promise.withResolvers<LocalAgentHookFootprint>()
    vi.useFakeTimers()
    const proof = startAgentHookBirthProof(store, {
      rootTrace: 'absent',
      readFootprint: () => footprint.promise
    })
    await vi.advanceTimersByTimeAsync(3000)
    store.updateSettings({ agentDefaultSurface })
    store.updateOnboarding({ closedAt: 1 })
    expect(advanceAgentHookAdmission(store)).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    footprint.resolve('absent')
    await proof
    expect(readAgentHookAdmissionPhase(store.getSettings())).toBe(
      agentDefaultSurface === 'chat' ? 'settled' : 'awaiting_launch'
    )
    expect(store.getSettings().agentStatusHooksEnabled).toBe(agentDefaultSurface === 'terminal')
  }
)
