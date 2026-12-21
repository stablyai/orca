import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  agentHookSettingsForOtherHost,
  parseAgentHookAdmission,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'
import { Store } from '../../persistence/loading-store/store'
import type { AsyncProfileStateAuthority } from '../../persistence/loading-store/profile-writing/profile-state-authority'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import {
  adoptLoginShellAgentHomesForBirthProof,
  parseLoginShellAgentHomeProbeResult
} from './agent-home-login-shell'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprint
} from './local-agent-hook-footprint'
import {
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof,
  startAgentHookBirthProof,
  type BirthProofAdoptOptions
} from './agent-hook-birth-proof'
import {
  desktopOrcaEntryTraceInput,
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from './orca-root-trace'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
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
  flush?: () => Promise<unknown>
}

function prove(input: ProveInput) {
  const updateSettingsAndFlush = vi.fn(() => input.flush?.() ?? Promise.resolve())
  const readFootprint = vi.fn(
    () => input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprint>('absent')
  )
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: input.born ?? true, updateSettingsAndFlush },
    {
      active: input.active ?? true,
      isServeMode: input.isServeMode ?? false,
      rootTrace: input.rootTrace ?? 'absent',
      waitMs: input.waitMs ?? 50,
      adoptLoginShellHomes: input.adoptLoginShellHomes,
      readFootprint
    }
  )
  return { proof, updateSettingsAndFlush, readFootprint }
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

it('records v3 waiting admission only when pristine across Orca roots and local agent folders', async () => {
  expect(AGENT_HOOK_CONSENT_ACTIVE).toBe(false)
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

  const updateSettingsAndFlush = vi.fn(async () => {})
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettingsAndFlush },
    {
      active: true,
      isServeMode: false,
      rootTrace,
      waitMs: 500,
      readFootprint: ({ timeoutMs }) =>
        readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux', timeoutMs })
    }
  )
  expect(proof).not.toBeNull()
  expect(pendingAgentHookBirthProof()).toBe(proof)
  await proof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(updateSettingsAndFlush).toHaveBeenCalledExactlyOnceWith(
    { agentHookAdmission: { version: 3, phase: 'waiting' } },
    expect.objectContaining({ shouldUpdate: expect.any(Function) })
  )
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
  const updateSettingsAndFlush = vi.fn(async () => {})
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettingsAndFlush },
    {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      waitMs: 500,
      readFootprint: ({ timeoutMs }) =>
        readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux', timeoutMs })
    }
  )
  await proof
  expect(updateSettingsAndFlush).not.toHaveBeenCalled()
})

const noWaitCases: readonly (readonly [string, ProveInput])[] = [
  ['a saved profile', { born: false }],
  ['a build with birth capture dormant', { active: false }],
  ['Electron serve mode', { isServeMode: true }],
  ['an Orca folder that already has content', { rootTrace: 'present' }],
  ['an Orca folder that cannot be read', { rootTrace: 'unknown' }]
]

it.each(noWaitCases)('keeps %s on the default route without waiting or reading', (_name, input) => {
  const { proof, updateSettingsAndFlush, readFootprint } = prove(input)
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettingsAndFlush).not.toHaveBeenCalled()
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
  const { proof, updateSettingsAndFlush } = prove(input)
  await proof
  expect(updateSettingsAndFlush).not.toHaveBeenCalled()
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
    expect(
      readAgentHookAdmissionPhase({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests runtime rejection of malformed persisted records.
        agentHookAdmission: invalid as AgentHookAdmission
      })
    ).toBeNull()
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

  // Quitting before the birth flush settles cleanly without persisting admission.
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
  await quittingStore.freezeWritesAsync()
  releaseFootprint('absent')
  await quitProof
  expect(pendingAgentHookBirthProof()).toBeNull()
  expect(quittingStore.getSettings().agentHookAdmission).toBeUndefined()
})

it('parses login-shell printenv results without pipefail ambiguity and rejects errors or truncation', () => {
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
  'handles pipefail login shells, preserves explicit homes, and never mutates env after timeout',
  async () => {
    const dir = makeTempDir('orca-birth-shell-')

    // Shell with pipefail: unset variable exits 1 cleanly, set variable adopts its path, explicit env stays.
    const pipefailShell = join(dir, 'pipefail-shell.sh')
    writeFileSync(
      pipefailShell,
      '#!/bin/sh\nset -e\nif [ "$2" = "printenv GROK_HOME" ]; then echo "/from/login/grok"; exit 0; fi\nexit 1\n'
    )
    chmodSync(pipefailShell, 0o755)
    vi.stubEnv('SHELL', pipefailShell)
    const adoptedEnv: NodeJS.ProcessEnv = { KIRO_HOME: '/explicit/kiro' }
    expect(await adoptLoginShellAgentHomesForBirthProof(adoptedEnv, { timeoutMs: 500 })).toBe(true)
    expect(adoptedEnv).toEqual({ GROK_HOME: '/from/login/grok', KIRO_HOME: '/explicit/kiro' })

    const unsetEnv: NodeJS.ProcessEnv = { GROK_HOME: '/explicit/grok' }
    expect(await adoptLoginShellAgentHomesForBirthProof(unsetEnv, { timeoutMs: 500 })).toBe(true)
    expect(unsetEnv).toEqual({ GROK_HOME: '/explicit/grok' })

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
    const { proof, updateSettingsAndFlush, readFootprint } = prove({
      waitMs: 40,
      adoptLoginShellHomes: (options) => {
        observedSignal = options.signal
        return adoptLoginShellAgentHomesForBirthProof(timedOutEnv, options)
      }
    })
    await proof
    expect(observedSignal?.aborted).toBe(true)
    expect(timedOutEnv.GROK_HOME).toBeUndefined()
    expect(readFootprint).not.toHaveBeenCalled()
    expect(updateSettingsAndFlush).not.toHaveBeenCalled()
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
