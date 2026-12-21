import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentHookSettingsForOtherHost,
  parseAgentHookAdmission,
  parseAgentHookRoute,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'
import { applySettingsUpdateSideEffects } from '../../ipc/settings/settings-update-side-effects'
import { Store } from '../../persistence/loading-store/store'
import type { AsyncProfileStateAuthority } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { clearHostQuitPending, markHostQuitPending } from '../../startup/quit/host-shutdown-state'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import {
  adoptLoginShellAgentHomesForBirthProof,
  parseLoginShellAgentHomeProbeResult
} from './agent-home-login-shell'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprint
} from './local-agent-hook-footprint'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof,
  startAgentHookBirthProof,
  type BirthProofAdoptOptions
} from './agent-hook-birth-proof'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'
import {
  desktopOrcaEntryTraceInput,
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from './orca-root-trace'

const hookDispatches = vi.hoisted(() => [] as { enabled: boolean; agents?: readonly string[] }[])
const startupManagedDispatches = vi.hoisted(() => ({ count: 0 }))

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))
vi.mock('../../agent-hooks/installation/managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: async (
    enabled: boolean,
    _settings?: unknown,
    options?: { agents?: readonly string[] }
  ) => {
    hookDispatches.push({ enabled, agents: options?.agents })
    return []
  },
  installManagedAgentHooks: async () => {
    startupManagedDispatches.count += 1
    return []
  }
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

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  hookDispatches.length = 0
  startupManagedDispatches.count = 0
  quitTeardownStartGate.resetForTests()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type ProveInput = {
  born?: boolean
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  adoptLoginShellHomes?: (options: BirthProofAdoptOptions) => Promise<boolean>
  footprint?: () => Promise<LocalAgentHookFootprint>
  writeDomains?: () => Promise<void>
}

function createAsyncTestStore(options: {
  dir: string
  savedState?: string
  writeDomains: () => Promise<void>
}): Store {
  const authority: AsyncProfileStateAuthority = {
    asynchronous: true,
    readSerializedState: () => options.savedState,
    assertWritable: () => {},
    abort: async () => {},
    assertCurrentRevision: async () => {},
    writeSerializedDomains: () => options.writeDomains(),
    writeSerializedAutomationRuns: async () => {},
    writeAutomationRunsPatch: async () => {},
    writeSerializedState: () => options.writeDomains(),
    writeCompleteSerializedDomains: () => options.writeDomains(),
    quarantineDatabase: () => {
      throw new Error('unused')
    },
    close: async () => {}
  }
  return new Store({
    dataFile: join(options.dir, 'orca-data.json'),
    profileStateAuthority: authority,
    skipLayoutOwnerLoadRepairs: true
  })
}

function prove(input: ProveInput) {
  const dir = makeTempDir('orca-birth-prove-')
  const store = createAsyncTestStore({
    dir,
    savedState: input.born === false ? JSON.stringify({}) : undefined,
    writeDomains: input.writeDomains ?? (async () => {})
  })
  let footprintReads = 0
  const proof = startAgentHookBirthProof(store, {
    active: input.active ?? true,
    isServeMode: input.isServeMode ?? false,
    rootTrace: input.rootTrace ?? 'absent',
    waitMs: input.waitMs ?? 50,
    adoptLoginShellHomes: input.adoptLoginShellHomes,
    readFootprint: () => {
      footprintReads += 1
      return input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprint>('absent')
    }
  })
  return { proof, store, footprintReads: () => footprintReads }
}

it('records v3 waiting admission only when pristine across Orca roots and local agent folders', async () => {
  const scope = makeTempDir('orca-birth-pristine-')
  const home = join(scope, 'home')
  const userData = join(scope, 'user-data')
  const xdgConfig = join(scope, 'xdg-config')
  const xdgData = join(scope, 'xdg-data')
  mkdirSync(home, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData
  }
  const roots = [userData, ...knownOrcaAccountRoots(home, env)]
  const rootTrace = readOrcaRootTrace(roots, savedOrcaProfileMarkers(userData), true)
  expect(rootTrace).toBe('absent')

  const store = createAsyncTestStore({ dir: scope, writeDomains: async () => {} })
  const proof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace,
    waitMs: 500,
    readFootprint: ({ timeoutMs }) =>
      readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux', timeoutMs })
  })
  expect(proof).not.toBeNull()
  expect(pendingAgentHookBirthProof()).toBe(proof)
  await proof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(store.getSettings().agentHookAdmission).toEqual({ version: 3, phase: 'waiting' })
})

it('stays legacy and writes nothing when the local footprint reader finds an existing hook', async () => {
  const scope = makeTempDir('orca-birth-hook-present-')
  const home = join(scope, 'home')
  const claudeDir = join(home, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(
    join(claudeDir, 'settings.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'orca-agent-status stop' }] }] } })
  )
  const env: NodeJS.ProcessEnv = { HOME: home }
  const store = createAsyncTestStore({ dir: scope, writeDomains: async () => {} })
  const proof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: ({ timeoutMs }) =>
      readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux', timeoutMs })
  })
  await proof
  expect(store.getSettings().agentHookAdmission).toBeUndefined()
})

const noWaitCases: readonly (readonly [string, ProveInput])[] = [
  ['a saved profile', { born: false }],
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
  ['an existing hook', { footprint: () => Promise.resolve('present') }],
  ['an unreadable agent config', { footprint: () => Promise.resolve('unknown') }],
  ['a failed read', { footprint: () => Promise.reject(new Error('read failed')) }],
  ['a read that never finishes', { footprint: () => new Promise(() => {}) }],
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
    footprint: () => {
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
  for (const phase of ['waiting', 'awaiting_launch', 'settled'] as const) {
    const admission: AgentHookAdmission = { version: 3, phase }
    expect(parseAgentHookAdmission(admission)).toEqual(admission)
    expect(readAgentHookAdmissionPhase({ agentHookAdmission: admission })).toBe(phase)
    expect(agentHookSettingsForOtherHost({ agentHookAdmission: admission })).toEqual({
      agentHookAdmission: undefined
    })
  }
  for (const invalid of [
    undefined,
    null,
    'waiting',
    { version: 1, state: 'candidate' },
    { version: 1, state: 'new' },
    { version: 2, state: 'new' },
    { version: 3, phase: 'unknown' },
    { version: 3 }
  ]) {
    expect(parseAgentHookAdmission(invalid)).toBeUndefined()
  }
  for (const malformed of [
    undefined,
    null,
    'waiting',
    { version: 3, phase: 'unknown' },
    { version: 3 }
  ]) {
    expect(parseAgentHookRoute({ agentHookAdmission: malformed })).toEqual({})
  }
  const v2 = { agentHookAdmission: { version: 2, state: 'new' } as const }
  expect(agentHookSettingsForOtherHost(v2)).toBe(v2)

  // Renderer IPC must strip agentHookAdmission unconditionally even while old consent is off.
  const sanitized = sanitizeRendererSettingsUpdate({
    agentHookAdmission: { version: 3, phase: 'settled' },
    theme: 'dark'
  })
  expect('agentHookAdmission' in sanitized).toBe(false)
  expect(sanitized.theme).toBe('dark')
})

it('flushes v3 admission before releasing held writers and rolls back on known, indeterminate, and finalized failures', async () => {
  const dir = makeTempDir('orca-birth-durable-')

  // Existing documents and imported snapshots are never classified as born this load.
  const existingStore = createAsyncTestStore({
    dir,
    savedState: JSON.stringify({}),
    writeDomains: async () => {}
  })
  expect(existingStore.profileBornThisLoad).toBe(false)
  const importedStore = new Store({
    dataFile: join(dir, 'imported.json'),
    serializedState: JSON.stringify({}),
    skipLayoutOwnerLoadRepairs: true
  })
  expect(importedStore.profileBornThisLoad).toBe(false)

  // Held writers wait until the durable flush commits, not merely until tentative settings are written.
  let releaseFlush!: () => void
  const flushingStore = createAsyncTestStore({
    dir,
    writeDomains: () =>
      new Promise<void>((resolve) => {
        releaseFlush = resolve
      })
  })
  expect(flushingStore.profileBornThisLoad).toBe(true)
  const observed: (AgentHookAdmission | undefined)[] = []
  const successProof = startAgentHookBirthProof(flushingStore, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: async () => 'absent'
  })
  runAfterAgentHookBirthProof(successProof, () => {
    observed.push(flushingStore.getSettings().agentHookAdmission)
  })
  const launch = runSyncOrAfterAgentHookBirthProof(() => {
    observed.push(flushingStore.getSettings().agentHookAdmission)
  })
  await vi.waitFor(() => expect(releaseFlush).toBeTypeOf('function'))
  expect(observed).toEqual([])
  expect(pendingAgentHookBirthProof()).toBe(successProof)

  releaseFlush()
  await successProof
  await launch
  expect(observed).toEqual([
    { version: 3, phase: 'waiting' },
    { version: 3, phase: 'waiting' }
  ])
  expect(runSyncOrAfterAgentHookBirthProof(() => 'now')).toBe('now')

  // Indeterminate and known flush failures roll back admission before releasing held writers.
  for (const error of [
    new Error('disk full'),
    new ProfileStateWriterError('uncertain-write', 'write outcome uncertain', 'indeterminate')
  ]) {
    let rejectFlush!: (err: Error) => void
    const failingStore = createAsyncTestStore({
      dir,
      writeDomains: () =>
        new Promise<void>((_resolve, reject) => {
          rejectFlush = reject
        })
    })
    let seenAfterRelease: AgentHookAdmission | undefined = { version: 3, phase: 'settled' }
    const failedProof = startAgentHookBirthProof(failingStore, {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      waitMs: 500,
      readFootprint: async () => 'absent'
    })
    const held = runSyncOrAfterAgentHookBirthProof(() => {
      seenAfterRelease = failingStore.getSettings().agentHookAdmission
    })
    await vi.waitFor(() => expect(rejectFlush).toBeTypeOf('function'))
    rejectFlush(error)
    await failedProof
    await held
    expect(seenAfterRelease).toBeUndefined()
    expect(failingStore.getSettings().agentHookAdmission).toBeUndefined()
  }

  // An already-written admission is never overwritten by a later birth flush.
  const presetStore = createAsyncTestStore({ dir, writeDomains: async () => {} })
  presetStore.updateSettings({ agentHookAdmission: { version: 3, phase: 'awaiting_launch' } })
  const presetProof = startAgentHookBirthProof(presetStore, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: async () => 'absent'
  })
  await presetProof
  expect(presetStore.getSettings().agentHookAdmission).toEqual({
    version: 3,
    phase: 'awaiting_launch'
  })

  // Quitting before the birth flush settles cleanly without persisting admission or starting deferred work.
  const quittingStore = createAsyncTestStore({ dir, writeDomains: async () => {} })
  let releaseFootprint!: (value: LocalAgentHookFootprint) => void
  const quitProof = startAgentHookBirthProof(quittingStore, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseFootprint = resolve
      })
  })
  await vi.waitFor(() => expect(releaseFootprint).toBeTypeOf('function'))
  // A pending, vetoable quit must not mark hook startup as quitting.
  markHostQuitPending()
  try {
    expect(isHookStartupQuitting(quittingStore)).toBe(false)
  } finally {
    clearHostQuitPending()
  }
  await quittingStore.freezeWritesAsync()
  expect(isHookStartupQuitting(quittingStore)).toBe(true)
  releaseFootprint('absent')
  await quitProof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(quittingStore.getSettings().agentHookAdmission).toBeUndefined()

  // Committed will-quit blocks both admission persistence and deferred positive startup before shutdown latches.
  const committedQuitStore = createAsyncTestStore({ dir, writeDomains: async () => {} })
  let releaseCommittedQuit!: (value: LocalAgentHookFootprint) => void
  const committedQuitProof = startAgentHookBirthProof(committedQuitStore, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseCommittedQuit = resolve
      })
  })
  await vi.waitFor(() => expect(releaseCommittedQuit).toBeTypeOf('function'))
  runAfterAgentHookBirthProof(committedQuitProof, () =>
    reconcileStartupManagedAgentHooks({
      getSettings: () => committedQuitStore.getSettings(),
      isQuitting: () => isHookStartupQuitting(committedQuitStore),
      shouldHydrateShellPath: false
    })
  )
  quitTeardownStartGate.tryStart({ preventDefault: () => {} })
  try {
    expect(isHookStartupQuitting(committedQuitStore)).toBe(true)
    releaseCommittedQuit('absent')
    await committedQuitProof
    await new Promise((resolve) => setImmediate(resolve))
    expect(pendingAgentHookBirthProof()).toBeNull()
    expect(committedQuitStore.getSettings().agentHookAdmission).toBeUndefined()
    expect(startupManagedDispatches.count).toBe(0)
  } finally {
    quitTeardownStartGate.resetForTests()
  }
})

it('drops superseded hook directions held behind birth proof while keeping explicit-on repairs and non-blocking unrelated saves', async () => {
  const dir = makeTempDir('orca-birth-settings-race-')
  const store = createAsyncTestStore({ dir, writeDomains: async () => {} })
  let releaseFootprint!: (value: LocalAgentHookFootprint) => void
  const proof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseFootprint = resolve
      })
  })
  await vi.waitFor(() => expect(releaseFootprint).toBeTypeOf('function'))

  // Unrelated saves finish immediately without waiting on birth proof.
  const beforeLang = store.getSettings()
  const afterLang = store.updateSettings({ uiLanguage: 'de' })
  await applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { uiLanguage: 'de' },
    before: beforeLang,
    result: afterLang
  })
  expect(pendingAgentHookBirthProof()).toBe(proof)
  expect(hookDispatches).toEqual([])

  // Concurrent off then on while proof is held drops the superseded off and dispatches one install.
  const beforeOff = store.getSettings()
  const afterOff = store.updateSettings({ agentStatusHooksEnabled: false })
  const offSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentStatusHooksEnabled: false },
    before: beforeOff,
    result: afterOff
  })
  const afterOn = store.updateSettings({ agentStatusHooksEnabled: true })
  const onSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentStatusHooksEnabled: true },
    before: afterOff,
    result: afterOn
  })
  releaseFootprint('present')
  await Promise.all([proof, offSideEffect, onSideEffect])
  expect(hookDispatches).toEqual([{ enabled: true, agents: undefined }])

  // Genuine explicit-on repair still dispatches once after a held proof.
  hookDispatches.length = 0
  let releaseRepair!: (value: LocalAgentHookFootprint) => void
  const repairProof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseRepair = resolve
      })
  })
  await vi.waitFor(() => expect(releaseRepair).toBeTypeOf('function'))
  const beforeRepair = store.getSettings()
  const afterRepair = store.updateSettings({ agentStatusHooksEnabled: true })
  const repairSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentStatusHooksEnabled: true },
    before: beforeRepair,
    result: afterRepair
  })
  releaseRepair('present')
  await Promise.all([repairProof, repairSideEffect])
  expect(hookDispatches).toEqual([{ enabled: true, agents: undefined }])
})

it('keeps a Hermes plugin repair held behind birth proof when a follow-up patch adds an unrelated env var', async () => {
  const dir = makeTempDir('orca-birth-hermes-env-')
  const store = createAsyncTestStore({ dir, writeDomains: async () => {} })
  let releaseHermes!: (value: LocalAgentHookFootprint) => void
  const hermesProof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseHermes = resolve
      })
  })
  await vi.waitFor(() => expect(releaseHermes).toBeTypeOf('function'))
  const hermesHome = join(dir, 'hermes-home')
  const beforeMove = store.getSettings()
  const movedEnv = { hermes: { HERMES_HOME: hermesHome } }
  const afterMove = store.updateSettings({ agentDefaultEnv: movedEnv })
  const moveSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentDefaultEnv: movedEnv },
    before: beforeMove,
    result: afterMove
  })
  const extraEnv = { hermes: { HERMES_HOME: hermesHome, UNRELATED_VAR: '1' } }
  const afterExtra = store.updateSettings({ agentDefaultEnv: extraEnv })
  const extraSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentDefaultEnv: extraEnv },
    before: afterMove,
    result: afterExtra
  })
  releaseHermes('present')
  await Promise.all([hermesProof, moveSideEffect, extraSideEffect])
  expect(hookDispatches).toEqual([{ enabled: true, agents: ['hermes'] }])

  // Returning to an earlier HERMES_HOME (B -> C -> B) while proof is held coalesces to one Hermes install.
  hookDispatches.length = 0
  let releaseCoalesced!: (value: LocalAgentHookFootprint) => void
  const coalescedProof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    readFootprint: () =>
      new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseCoalesced = resolve
      })
  })
  await vi.waitFor(() => expect(releaseCoalesced).toBeTypeOf('function'))
  const homeB = join(dir, 'hermes-home-b')
  const homeC = join(dir, 'hermes-home-c')
  const envB = { hermes: { HERMES_HOME: homeB } }
  const envC = { hermes: { HERMES_HOME: homeC } }
  const beforeB1 = store.getSettings()
  const afterB1 = store.updateSettings({ agentDefaultEnv: envB })
  const b1SideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentDefaultEnv: envB },
    before: beforeB1,
    result: afterB1
  })
  const afterC = store.updateSettings({ agentDefaultEnv: envC })
  const cSideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentDefaultEnv: envC },
    before: afterB1,
    result: afterC
  })
  const afterB2 = store.updateSettings({ agentDefaultEnv: envB })
  const b2SideEffect = applySettingsUpdateSideEffects({
    store,
    sanitizedArgs: { agentDefaultEnv: envB },
    before: afterC,
    result: afterB2
  })
  releaseCoalesced('present')
  await Promise.all([coalescedProof, b1SideEffect, cSideEffect, b2SideEffect])
  expect(hookDispatches).toEqual([{ enabled: true, agents: ['hermes'] }])
})

it('parses login-shell printenv results and rejects stderr, unterminated records, CR, errors, or truncation', () => {
  expect(
    parseLoginShellAgentHomeProbeResult({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
  ).toEqual({ status: 'unset' })
  expect(
    parseLoginShellAgentHomeProbeResult({
      code: 0,
      signal: null,
      stdout: '/custom/grok/\n',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
  ).toEqual({ status: 'set', value: '/custom/grok' })
  expect(
    parseLoginShellAgentHomeProbeResult({
      code: 0,
      signal: null,
      stdout: '\n',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
  ).toEqual({ status: 'unset' })
  for (const bad of [
    { code: 0, signal: null, stdout: '/custom/grok\n', stderr: 'profile error\n', timedOut: false },
    { code: 0, signal: null, stdout: '/custom/grok', stderr: '', timedOut: false },
    { code: 0, signal: null, stdout: '/custom/grok\r\n', stderr: '', timedOut: false },
    { code: 0, signal: null, stdout: '\r\n', stderr: '', timedOut: false },
    { code: 1, signal: null, stdout: '', stderr: 'profile error\n', timedOut: false },
    { code: 1, signal: null, stdout: 'motd\n', stderr: '', timedOut: false },
    { code: 2, signal: null, stdout: '', stderr: '', timedOut: false },
    { code: 127, signal: null, stdout: '', stderr: 'not found', timedOut: false },
    { code: 0, signal: null, stdout: '', stderr: '', timedOut: false },
    { code: 0, signal: null, stdout: 'relative/path\n', stderr: '', timedOut: false },
    { code: 0, signal: null, stdout: '/a\n/b\n', stderr: '', timedOut: false },
    {
      code: 0,
      signal: null,
      stdout: '/custom/grok\n',
      stderr: '',
      timedOut: false,
      outputTruncated: true
    },
    { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: false },
    { code: 0, signal: null, stdout: '/custom/grok\n', stderr: '', timedOut: true }
  ]) {
    expect(parseLoginShellAgentHomeProbeResult(bad)).toEqual({ status: 'unknown' })
  }
})

it.skipIf(process.platform === 'win32')(
  'executes printenv under a pipefail login shell, preserves explicit homes, and never mutates env after timeout',
  async () => {
    const dir = makeTempDir('orca-birth-shell-')

    // Disposable bash login shell with pipefail that actually executes the supplied printenv command.
    const pipefailShell = join(dir, 'pipefail-shell.sh')
    writeFileSync(
      pipefailShell,
      '#!/usr/bin/env bash\nset -euo pipefail\nexport GROK_HOME="/from/login/grok"\nunset KIRO_HOME\neval "$2"\n'
    )
    chmodSync(pipefailShell, 0o755)
    vi.stubEnv('SHELL', pipefailShell)
    const adoptedEnv: NodeJS.ProcessEnv = { KIRO_HOME: '/explicit/kiro' }
    expect(await adoptLoginShellAgentHomesForBirthProof(adoptedEnv, { timeoutMs: 500 })).toBe(true)
    expect(adoptedEnv).toEqual({ GROK_HOME: '/from/login/grok', KIRO_HOME: '/explicit/kiro' })

    const unsetEnv: NodeJS.ProcessEnv = { GROK_HOME: '/explicit/grok' }
    expect(await adoptLoginShellAgentHomesForBirthProof(unsetEnv, { timeoutMs: 500 })).toBe(true)
    expect(unsetEnv).toEqual({ GROK_HOME: '/explicit/grok' })

    const bothEnv: NodeJS.ProcessEnv = {}
    expect(await adoptLoginShellAgentHomesForBirthProof(bothEnv, { timeoutMs: 500 })).toBe(true)
    expect(bothEnv).toEqual({ GROK_HOME: '/from/login/grok' })

    vi.stubEnv('SHELL', join(dir, 'missing-shell'))
    const failedEnv: NodeJS.ProcessEnv = {}
    expect(await adoptLoginShellAgentHomesForBirthProof(failedEnv, { timeoutMs: 200 })).toBe(false)
    expect(failedEnv.GROK_HOME).toBeUndefined()

    const slowShell = join(dir, 'slow-shell.sh')
    writeFileSync(slowShell, '#!/bin/sh\nsleep 2\necho /should-not-be-adopted\n')
    chmodSync(slowShell, 0o755)
    vi.stubEnv('SHELL', slowShell)
    const timedOutEnv: NodeJS.ProcessEnv = {}
    let observedSignal: AbortSignal | undefined
    const { proof, store, footprintReads } = prove({
      waitMs: 40,
      adoptLoginShellHomes: (options) => {
        observedSignal = options.signal
        return adoptLoginShellAgentHomesForBirthProof(timedOutEnv, options)
      }
    })
    await proof
    expect(observedSignal?.aborted).toBe(true)
    expect(timedOutEnv.GROK_HOME).toBeUndefined()
    expect(footprintReads()).toBe(0)
    expect(store.getSettings().agentHookAdmission).toBeUndefined()
  }
)

it('treats every Orca data root, inherited custom root, SQLite-only entry, and saved-profile marker as a trace', () => {
  const base = makeTempDir('orca-root-traces-')
  const cases: {
    label: string
    create: (
      home: string,
      userData: string,
      xdgCfg: string,
      xdgData: string,
      inheritedPath: string,
      inheritedLegacy: string
    ) => void
  }[] = [
    {
      label: 'profile index',
      create: (_h, u) => writeFileSync(join(u, 'orca-profile-index.json'), '{}')
    },
    {
      label: 'profile index backup',
      create: (_h, u) => writeFileSync(join(u, 'orca-profile-index.json.bak'), '{}')
    },
    {
      label: 'legacy orca-data.json',
      create: (_h, u) => writeFileSync(join(u, 'orca-data.json'), '{}')
    },
    {
      label: 'indexless SQLite file in userData',
      create: (_h, u) => writeFileSync(join(u, 'orca-profile-state.sqlite'), '')
    },
    { label: '~/.orca entry', create: (h) => writeFileSync(join(h, '.orca', 'marker'), '') },
    {
      label: '~/.orca-remote entry',
      create: (h) => writeFileSync(join(h, '.orca-remote', 'marker'), '')
    },
    { label: '.config/orca', create: (h) => writeFileSync(join(h, '.config', 'orca', 'x'), '') },
    {
      label: '.local/share/Orca',
      create: (h) => writeFileSync(join(h, '.local', 'share', 'Orca', 'x'), '')
    },
    {
      label: 'Library/Application Support/orca-dev',
      create: (h) => writeFileSync(join(h, 'Library', 'Application Support', 'orca-dev', 'x'), '')
    },
    {
      label: 'XDG_CONFIG_HOME/orca-dev-wt',
      create: (_h, _u, cfg) => writeFileSync(join(cfg, 'orca-dev-wt', 'x'), '')
    },
    {
      label: 'XDG_DATA_HOME/orca',
      create: (_h, _u, _cfg, data) => writeFileSync(join(data, 'orca', 'x'), '')
    },
    {
      label: 'inherited ORCA_USER_DATA_PATH',
      create: (_h, _u, _cfg, _data, inherited) =>
        writeFileSync(savedOrcaProfileMarkers(inherited)[0], '{}')
    },
    {
      label: 'inherited ORCA_USER_DATA',
      create: (_h, _u, _cfg, _data, _inherited, legacy) =>
        writeFileSync(savedOrcaProfileMarkers(legacy)[0], '{}')
    }
  ]

  for (const [index, entry] of cases.entries()) {
    const scope = join(base, `case-${index}`)
    const home = join(scope, 'home')
    const userData = join(scope, 'user-data')
    const xdgCfg = join(scope, 'xdg-cfg')
    const xdgData = join(scope, 'xdg-data')
    const inheritedPath = join(scope, 'custom-A')
    const inheritedLegacy = join(scope, 'custom-legacy')
    mkdirSync(userData, { recursive: true })
    mkdirSync(inheritedPath, { recursive: true })
    mkdirSync(inheritedLegacy, { recursive: true })
    mkdirSync(join(home, '.orca'), { recursive: true })
    mkdirSync(join(home, '.orca-remote'), { recursive: true })
    mkdirSync(join(home, '.config', 'orca'), { recursive: true })
    mkdirSync(join(home, '.local', 'share', 'Orca'), { recursive: true })
    mkdirSync(join(home, 'Library', 'Application Support', 'orca-dev'), { recursive: true })
    mkdirSync(join(xdgCfg, 'orca-dev-wt'), { recursive: true })
    mkdirSync(join(xdgData, 'orca'), { recursive: true })
    const env: NodeJS.ProcessEnv = {
      XDG_CONFIG_HOME: xdgCfg,
      XDG_DATA_HOME: xdgData,
      ORCA_USER_DATA_PATH: inheritedPath,
      ORCA_USER_DATA: inheritedLegacy
    }
    const roots = [userData, ...knownOrcaAccountRoots(home, env)]
    const markers = savedOrcaProfileMarkers(userData)
    expect(readOrcaRootTrace(roots, markers, true), `empty before ${entry.label}`).toBe('absent')
    entry.create(home, userData, xdgCfg, xdgData, inheritedPath, inheritedLegacy)
    expect(readOrcaRootTrace(roots, markers, true), `trace for ${entry.label}`).toBe('present')
  }

  // Pre-override default userData counts as a trace.
  const overrideScope = join(base, 'user-data-override')
  const overrideAppData = join(overrideScope, 'app-data')
  const overrideDefault = join(overrideAppData, 'OrcaCustom')
  const overrideChosen = join(overrideScope, 'custom-dir')
  const [overrideRoots, overrideMarkers] = desktopOrcaEntryTraceInput(
    { getPath: () => overrideAppData, getName: () => 'OrcaCustom' },
    overrideChosen,
    join(overrideScope, 'home'),
    {}
  )
  expect(readOrcaRootTrace(overrideRoots, overrideMarkers, true)).toBe('absent')
  mkdirSync(overrideDefault, { recursive: true })
  writeFileSync(join(overrideDefault, 'marker'), '')
  expect(readOrcaRootTrace(overrideRoots, overrideMarkers, true)).toBe('present')

  // Windows: an existing Orca folder counts as a trace even when empty.
  const winScope = join(base, 'win-redirected')
  const winHome = join(winScope, 'user')
  const winRedirectedAppData = join(winScope, 'redirected-appdata')
  const winDefaultOrca = join(winHome, 'AppData', 'Roaming', 'orca')
  const winRoots = knownOrcaAccountRoots(
    winHome,
    { APPDATA: winRedirectedAppData, USERPROFILE: winHome },
    [winRedirectedAppData],
    'win32'
  )
  expect(readOrcaRootTrace(winRoots, [], false)).toBe('absent')
  mkdirSync(winDefaultOrca, { recursive: true })
  expect(readOrcaRootTrace(winRoots, [], false)).toBe('present')
})
