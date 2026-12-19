import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  isAgentHookConsentProfile,
  readAgentHookRolloutV1,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { fetchNudge } from '../../updater/nudges/nudge-campaign'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../updater/rollout/rollout-flags'
import {
  adoptLoginShellAgentHomesForBirthProof,
  type LoginShellAgentHomeAdoptResult
} from './agent-home-login-shell'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprintResult
} from './local-agent-hook-footprint'
import {
  _resetAgentHookBirthProofForTests,
  joinPendingAgentHookBirthProof,
  pendingAgentHookBirthProof,
  pendingAgentHookBirthProofForLaunch,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof,
  setAgentHookBirthProofObserver,
  startAgentHookBirthProof,
  type AgentHookBirthProofObservation,
  type BirthProofAdoptOptions
} from './agent-hook-birth-proof'
import { initializeAgentHookConsentTelemetry } from './install-telemetry'
import {
  desktopOrcaEntryTraceInput,
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from './orca-root-trace'

const { mockMainSessionFetch, mockUserData } = vi.hoisted(() => ({
  mockMainSessionFetch: vi.fn<() => Promise<Response>>(),
  mockUserData: { dir: '/nonexistent' }
}))

vi.mock('../../network/main-session-fetch', () => ({
  mainSessionFetch: () => mockMainSessionFetch()
}))

vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => mockUserData.dir
}))

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockReset()
  mockUserData.dir = '/nonexistent'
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
  totalWaitMs?: number
  isPackaged?: boolean
  appVersion?: string
  installId?: string | null
  fetchRollout?: () => Promise<{ ok: boolean }>
  adoptLoginShellHomes?: (
    options: BirthProofAdoptOptions
  ) => Promise<LoginShellAgentHomeAdoptResult>
  footprint?: () => Promise<LocalAgentHookFootprintResult>
  updateSettings?: (updates: { agentHookAdmission: unknown }) => unknown
  getSettings?: () => AgentHookConsentGlobalSettings | null | undefined
}

function prove(input: ProveInput) {
  const updateSettings = input.updateSettings ?? vi.fn()
  const readFootprint = vi.fn(
    () => input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprintResult>('absent')
  )
  const proof = startAgentHookBirthProof(
    {
      profileBornThisLoad: input.born ?? true,
      updateSettings,
      ...(input.getSettings ? { getSettings: input.getSettings } : {})
    },
    {
      active: input.active ?? true,
      isServeMode: input.isServeMode ?? false,
      rootTrace: input.rootTrace ?? 'absent',
      waitMs: input.waitMs ?? 50,
      ...(input.totalWaitMs !== undefined ? { totalWaitMs: input.totalWaitMs } : {}),
      ...(input.isPackaged !== undefined ? { isPackaged: input.isPackaged } : {}),
      ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
      ...(input.installId !== undefined ? { installId: input.installId } : {}),
      ...(input.fetchRollout ? { fetchRollout: input.fetchRollout } : {}),
      adoptLoginShellHomes: input.adoptLoginShellHomes,
      readFootprint
    }
  )
  return { proof, updateSettings, readFootprint }
}

it('records a new profile only when pristine across Orca roots and local agent folders', async () => {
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

  const updateSettings = vi.fn()
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettings },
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
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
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
  const updateSettings = vi.fn()
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettings },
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
  expect(updateSettings).not.toHaveBeenCalled()
})

const noWaitCases: readonly (readonly [string, ProveInput])[] = [
  ['a saved profile', { born: false }],
  ['a build with consent off', { active: false }],
  ['Electron serve mode', { isServeMode: true }],
  ['an Orca folder that already has content', { rootTrace: 'present' }],
  ['an Orca folder that cannot be read', { rootTrace: 'unknown' }]
]

it.each(noWaitCases)('keeps %s on the default route without waiting or reading', (_name, input) => {
  const { proof, updateSettings, readFootprint } = prove(input)
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
})

const failClosedCases: readonly (readonly [string, ProveInput])[] = [
  ['an existing hook', { footprint: () => Promise.resolve('present') }],
  ['an unreadable agent config', { footprint: () => Promise.resolve('unknown') }],
  ['a failed read', { footprint: () => Promise.reject(new Error('read failed')) }],
  ['a read that never finishes', { footprint: () => new Promise(() => {}) }],
  [
    'a failed login-shell adoption',
    { adoptLoginShellHomes: () => Promise.resolve('home_unknown') }
  ],
  [
    'a login-shell adoption rejection',
    { adoptLoginShellHomes: () => Promise.reject(new Error('shell failed')) }
  ],
  ['a login-shell adoption timeout', { adoptLoginShellHomes: () => new Promise(() => {}) }]
]

it.each(failClosedCases)('records nothing after %s', async (_name, input) => {
  const { proof, updateSettings } = prove(input)
  await proof
  expect(updateSettings).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')(
  'preserves shell spawn error, base timeout precedence, and late-abort safety during login-shell adoption',
  async () => {
    const dir = makeTempDir('orca-birth-shell-')
    // Already-set homes skip probes and stay adopted even with timeoutMs=0.
    expect(
      await adoptLoginShellAgentHomesForBirthProof(
        { GROK_HOME: '/grok', KIRO_HOME: '/kiro' },
        { timeoutMs: 0 }
      )
    ).toBe('adopted')

    vi.stubEnv('SHELL', join(dir, 'missing-shell'))
    const failedEnv: NodeJS.ProcessEnv = {}
    expect(await adoptLoginShellAgentHomesForBirthProof(failedEnv, { timeoutMs: 200 })).toBe(
      'error'
    )
    expect(failedEnv.GROK_HOME).toBeUndefined()

    const slowShell = join(dir, 'slow-shell.sh')
    writeFileSync(slowShell, '#!/bin/sh\nsleep 2\necho /should-not-be-adopted\n')
    chmodSync(slowShell, 0o755)
    vi.stubEnv('SHELL', slowShell)
    const timedOutEnv: NodeJS.ProcessEnv = {}
    let observedSignal: AbortSignal | undefined
    const { proof, updateSettings, readFootprint } = prove({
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
    expect(updateSettings).not.toHaveBeenCalled()
  }
)

it('treats every Orca data root, inherited custom root, and saved-profile marker as a trace', () => {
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
    { label: 'userData entry', create: (_h, u) => mkdirSync(join(u, 'logs'), { recursive: true }) },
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

  // Scale-script regression: CLI profile index at inherited ORCA_USER_DATA_PATH=A, desktop launched with --user-data-dir=B.
  const scaleScope = join(base, 'scale-inherited')
  const scaleHome = join(scaleScope, 'home')
  const customA = join(scaleScope, 'custom-A')
  const customATrailingSpace = join(scaleScope, 'custom-A ')
  const customB = join(scaleScope, 'custom-B')
  mkdirSync(customA, { recursive: true })
  mkdirSync(customATrailingSpace, { recursive: true })
  writeFileSync(savedOrcaProfileMarkers(customA)[0], '{}')
  writeFileSync(savedOrcaProfileMarkers(customATrailingSpace)[0], '{}')
  const scaleRoots = [
    customB,
    ...knownOrcaAccountRoots(scaleHome, { ORCA_USER_DATA_PATH: customA }, [
      join(scaleHome, '.config')
    ])
  ]
  expect(readOrcaRootTrace(scaleRoots, savedOrcaProfileMarkers(customB), true)).toBe('present')
  const trailingSpaceRoots = [
    customB,
    ...knownOrcaAccountRoots(
      scaleHome,
      { ORCA_USER_DATA_PATH: customATrailingSpace, ORCA_USER_DATA: 'relative-ignored' },
      [join(scaleHome, '.config')],
      'linux'
    )
  ]
  expect(trailingSpaceRoots).toContain(customATrailingSpace)
  expect(trailingSpaceRoots).not.toContain('relative-ignored')
  expect(readOrcaRootTrace(trailingSpaceRoots, savedOrcaProfileMarkers(customB), true)).toBe(
    'present'
  )

  // Pre-override default userData (e.g. custom product name before --user-data-dir=B) counts as a trace.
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

  // Windows: redirected appData and APPDATA still detect a previous %USERPROFILE%\AppData\Roaming\orca root.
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

it('adopts login-shell homes before reading footprint and holds launches until settled', async () => {
  const order: string[] = []
  let releaseRead!: (value: LocalAgentHookFootprintResult) => void
  const { proof, updateSettings } = prove({
    waitMs: 500,
    adoptLoginShellHomes: async () => {
      order.push('adopt')
      return 'adopted'
    },
    footprint: () => {
      order.push('read')
      return new Promise<LocalAgentHookFootprintResult>((resolve) => {
        releaseRead = resolve
      })
    }
  })
  runAfterAgentHookBirthProof(proof, () => {
    order.push('hooks')
  })
  const launch = runSyncOrAfterAgentHookBirthProof(() => {
    order.push('launch')
  })

  await Promise.resolve()
  await Promise.resolve()
  expect(order).toEqual(['adopt', 'read'])

  releaseRead('absent')
  await proof
  await launch
  expect(order).toEqual(['adopt', 'read', 'hooks', 'launch'])
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  // With no pending check, a launch runs synchronously.
  expect(runSyncOrAfterAgentHookBirthProof(() => 'now')).toBe('now')
})

it('delivers one observation per cause through the real handoff, stays silent with switch off, and reports admission write failures once', async () => {
  const scope = makeTempDir('orca-birth-telemetry-')
  const capture = async (input: ProveInput): Promise<AgentHookBirthProofObservation[]> => {
    _resetAgentHookBirthProofForTests()
    const seen: AgentHookBirthProofObservation[] = []
    setAgentHookBirthProofObserver((obs) => seen.push(obs))
    const { proof } = prove(input)
    await proof
    return seen
  }

  // Switch off emits nothing and reads nothing at telemetry init.
  const getSettingsOff = vi.fn(() => ({ agentHookAdmission: 'bad' }))
  initializeAgentHookConsentTelemetry({ getSettings: getSettingsOff })
  expect(getSettingsOff).not.toHaveBeenCalled()
  expect(await capture({ active: false })).toEqual([])
  expect(await capture({ isServeMode: true })).toEqual([])
  expect(await capture({ born: false })).toEqual([])

  // Pre-observer settlement is delivered once and never replayed.
  _resetAgentHookBirthProofForTests()
  prove({ rootTrace: 'present' })
  const buffered: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((obs) => buffered.push(obs))
  setAgentHookBirthProofObserver((obs) => buffered.push(obs))
  expect(buffered).toHaveLength(1)
  expect(buffered[0]?.detail).toEqual({ outcome: 'existing', reason: 'root_trace_present' })

  const cases: readonly (readonly [ProveInput, AgentHookBirthProofObservation['detail']])[] = [
    [{ rootTrace: 'unknown' }, { outcome: 'unknown', reason: 'root_trace_unknown' }],
    [{}, { outcome: 'new', reason: 'clean', rollout_config: 'absent_flag' }],
    [
      { footprint: () => Promise.resolve('present') },
      { outcome: 'existing', reason: 'footprint_present' }
    ],
    [
      { footprint: () => Promise.resolve('unknown') },
      { outcome: 'unknown', reason: 'footprint_unknown' }
    ],
    [
      { footprint: () => readLocalAgentHookFootprint({ homeDir: scope, env: {}, timeoutMs: 0 }) },
      { outcome: 'unknown', reason: 'timeout' }
    ],
    [{ waitMs: 0 }, { outcome: 'unknown', reason: 'timeout' }],
    [
      { adoptLoginShellHomes: () => Promise.resolve('home_unknown') },
      { outcome: 'unknown', reason: 'home_unknown' }
    ],
    [
      { adoptLoginShellHomes: () => Promise.resolve('error') },
      { outcome: 'unknown', reason: 'error' }
    ],
    [
      { footprint: () => Promise.reject(new Error('boom')) },
      { outcome: 'unknown', reason: 'error' }
    ]
  ]
  for (const [input, expected] of cases) {
    const seen = await capture(input)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.detail).toEqual(expected)
  }

  // Deterministic outer timeout settles once; late resolution cannot report a second time.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  _resetAgentHookBirthProofForTests()
  const timedOut: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((obs) => timedOut.push(obs))
  let resolveLate!: (value: LocalAgentHookFootprintResult) => void
  const { proof: timeoutProof } = prove({
    waitMs: 50,
    footprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (resolveLate = r))
  })
  await vi.advanceTimersByTimeAsync(50)
  await timeoutProof
  resolveLate('absent')
  await Promise.resolve()
  expect(timedOut).toHaveLength(1)
  expect(timedOut[0]?.detail).toEqual({ outcome: 'unknown', reason: 'timeout' })
  vi.useRealTimers()

  // Throwing undefined still records writeFailure once with inactive gate.
  const throwUndefined = await capture({
    getSettings: () => ({}),
    updateSettings: () => {
      throw undefined
    }
  })
  expect(throwUndefined).toHaveLength(1)
  expect(throwUndefined[0]?.detail).toEqual({ outcome: 'unknown', reason: 'store_write_failed' })
  expect(throwUndefined[0]?.writeFailure).toEqual({ error: undefined })
  expect(isAgentHookConsentProfile(throwUndefined[0]?.settings, true)).toBe(false)

  // Throwing after settings already hold v2 new treatment preserves the settled active gate and unknown outcome.
  let stored: AgentHookConsentGlobalSettings = {}
  const throwAfterMutate = await capture({
    getSettings: () => stored,
    updateSettings: () => {
      stored = { agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'treatment' } }
      throw Object.assign(new Error('readonly'), { code: 'EROFS' })
    }
  })
  expect(throwAfterMutate).toHaveLength(1)
  expect(throwAfterMutate[0]?.detail).toEqual({ outcome: 'unknown', reason: 'store_write_failed' })
  expect(throwAfterMutate[0]?.writeFailure?.error).toBeInstanceOf(Error)
  expect(isAgentHookConsentProfile(throwAfterMutate[0]?.settings, true)).toBe(true)
})

const jsonResponse = (body: unknown, ok = true) =>
  new Response(JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers: { 'content-type': 'application/json' }
  })

it('resolves remote rollout dial via single-flight fetchNudge, handles all rollout_config causes, and freezes saved arms', async () => {
  mockUserData.dir = makeTempDir('orca-birth-rollout-')

  // Single-flight: concurrent birth proof and UpdaterNudge fetchNudge() share one network call.
  const nudgePayload = {
    id: 'camp-1',
    minVersion: '1.0.0',
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 5 } } }
  }
  let releaseFetch!: (res: Response) => void
  mockMainSessionFetch.mockImplementationOnce(
    () => new Promise<Response>((resolve) => (releaseFetch = resolve))
  )
  const seen: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((obs) => seen.push(obs))
  const treated = prove({
    isPackaged: true,
    appVersion: '1.5.0',
    installId: 'consent-install-3',
    waitMs: 500,
    totalWaitMs: 1000
  })
  const updaterCall = fetchNudge()
  expect(mockMainSessionFetch).toHaveBeenCalledTimes(1)
  releaseFetch(jsonResponse(nudgePayload))
  await treated.proof
  expect(await updaterCall).toEqual({ id: 'camp-1', minVersion: '1.0.0', maxVersion: undefined })
  expect(treated.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'treatment' }
  })
  expect(seen).toHaveLength(1)
  expect(seen[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'fetched' })
  expect(readAgentHookRolloutV1(seen[0]?.settings)).toBe('treatment')

  // Cached config (already in memory from the fetch above) does not refetch; buckets >5% and exact 5% get control.
  for (const [installId, expectedArm] of [
    ['consent-install-3', 'treatment'],
    ['consent-install-12093', 'control'],
    ['consent-install-13', 'control'],
    [null, 'control']
  ] as const) {
    _resetAgentHookBirthProofForTests()
    const obs: AgentHookBirthProofObservation[] = []
    setAgentHookBirthProofObserver((o) => obs.push(o))
    const run = prove({ isPackaged: true, appVersion: '1.5.0', installId })
    await run.proof
    expect(run.updateSettings).toHaveBeenCalledExactlyOnceWith({
      agentHookAdmission: { version: 2, state: 'new', rolloutV1: expectedArm }
    })
    expect(obs[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'cached' })
  }
  expect(mockMainSessionFetch).toHaveBeenCalledTimes(1)

  // 0% => control, 100% (even with missing installId) => treatment, off => control.
  for (const [flagEntry, installId, expectedArm] of [
    [{ state: 'on', percent: 0 }, 'consent-install-3', 'control'],
    [{ state: 'on', percent: 100 }, null, 'treatment'],
    [{ state: 'off' }, 'consent-install-3', 'control']
  ] as const) {
    _resetAgentHookBirthProofForTests()
    resetRolloutConfigForTests()
    mockMainSessionFetch.mockResolvedValueOnce(
      jsonResponse({ rollout: { version: 1, flags: { 'agent-hook-consent': flagEntry } } })
    )
    const run = prove({ isPackaged: true, appVersion: '1.5.0', installId })
    await run.proof
    expect(run.updateSettings).toHaveBeenCalledExactlyOnceWith({
      agentHookAdmission: { version: 2, state: 'new', rolloutV1: expectedArm }
    })
  }

  // Block without flag => absent_flag + control.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockResolvedValueOnce(
    jsonResponse({ rollout: { version: 1, flags: { 'shared-codex-servers': { state: 'on' } } } })
  )
  const absentObs: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => absentObs.push(o))
  const absentRun = prove({ isPackaged: true, appVersion: '1.5.0', installId: 'consent-install-3' })
  await absentRun.proof
  expect(absentRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(absentObs[0]?.detail).toEqual({
    outcome: 'new',
    reason: 'clean',
    rollout_config: 'absent_flag'
  })

  // Network/HTTP failure => failed + control.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  mockMainSessionFetch.mockRejectedValueOnce(new Error('network down'))
  const failedObs: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => failedObs.push(o))
  const failedRun = prove({ isPackaged: true, appVersion: '1.5.0', installId: 'consent-install-3' })
  await failedRun.proof
  expect(failedRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(failedObs[0]?.detail).toEqual({
    outcome: 'new',
    reason: 'clean',
    rollout_config: 'failed'
  })

  // Unpackaged dev build, switch off, and existing profiles never fetch.
  const callsBefore = mockMainSessionFetch.mock.calls.length
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  const devRun = prove({ isPackaged: false, appVersion: '1.5.0', installId: 'consent-install-3' })
  await devRun.proof
  expect(devRun.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(prove({ active: false, isPackaged: true }).proof).toBeNull()
  expect(prove({ born: false, isPackaged: true }).proof).toBeNull()
  expect(mockMainSessionFetch.mock.calls.length).toBe(callsBefore)

  // Saved arm never moves after dial turns off or to 100%, and restart (born: false) never redraws.
  const savedTreatment: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'treatment' }
  }
  const savedControl: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  }
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'off' } } }
  })
  expect(isAgentHookConsentProfile(savedTreatment, true)).toBe(true)
  expect(
    prove({ born: false, isPackaged: true, getSettings: () => savedTreatment }).proof
  ).toBeNull()
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } }
  })
  expect(isAgentHookConsentProfile(savedControl, true)).toBe(false)
  expect(prove({ born: false, isPackaged: true, getSettings: () => savedControl }).proof).toBeNull()
})

it('settles immediately for launch-path waiters when only the nudge fetch is outstanding, while background writers wait up to the total cap', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  mockUserData.dir = makeTempDir('orca-birth-launch-settle-')

  // Case 1: footprint already done, nudge fetch still pending -> launch-path waiter settles immediately with control + timeout.
  let releaseSlowFetch!: (res: { ok: boolean }) => void
  const obs1: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs1.push(o))
  const run1 = prove({
    isPackaged: true,
    appVersion: '1.5.0',
    installId: 'consent-install-3',
    waitMs: 2_000,
    totalWaitMs: 2_500,
    fetchRollout: () => new Promise<{ ok: boolean }>((resolve) => (releaseSlowFetch = resolve))
  })
  // Allow footprint promise (already resolved) to advance into the rollout wait without advancing timers.
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(pendingAgentHookBirthProof()).toBe(run1.proof)
  expect(run1.updateSettings).not.toHaveBeenCalled()

  // Passive read does not release the rollout wait.
  expect(pendingAgentHookBirthProof()).toBe(run1.proof)
  await Promise.resolve()
  expect(run1.updateSettings).not.toHaveBeenCalled()

  // Launch-path waiter releases immediately (no timer advance!) and gets control + rollout_config 'timeout'.
  const launchWait = pendingAgentHookBirthProofForLaunch()
  expect(launchWait).toBe(run1.proof)
  await launchWait
  expect(run1.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs1).toHaveLength(1)
  expect(obs1[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })

  // Late fetch arrival (even with 100% treatment) cannot overwrite or emit a second observation.
  await recordRolloutPayload({
    rollout: { version: 1, flags: { 'agent-hook-consent': { state: 'on', percent: 100 } } }
  })
  releaseSlowFetch({ ok: true })
  await Promise.resolve()
  expect(run1.updateSettings).toHaveBeenCalledTimes(1)
  expect(obs1).toHaveLength(1)

  // Case 2: launch-path waiter arrives DURING footprint -> still waits for footprint, then settles immediately without waiting for nudge fetch.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  let releaseFootprint!: (value: LocalAgentHookFootprintResult) => void
  const obs2: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs2.push(o))
  const run2 = prove({
    isPackaged: true,
    appVersion: '1.5.0',
    installId: 'consent-install-3',
    waitMs: 2_000,
    totalWaitMs: 2_500,
    footprint: () => new Promise<LocalAgentHookFootprintResult>((r) => (releaseFootprint = r)),
    fetchRollout: () => new Promise<{ ok: boolean }>(() => {})
  })
  let joined = false
  const joinPromise = joinPendingAgentHookBirthProof(Promise.resolve()).then(() => {
    joined = true
  })
  await Promise.resolve()
  expect(joined).toBe(false)
  expect(run2.updateSettings).not.toHaveBeenCalled()

  releaseFootprint('absent')
  await joinPromise
  expect(joined).toBe(true)
  expect(run2.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs2[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })

  // Case 3: no launch-path waiter -> background writer waits up to total cap and times out cleanly at 2.5s.
  _resetAgentHookBirthProofForTests()
  resetRolloutConfigForTests()
  const obs3: AgentHookBirthProofObservation[] = []
  setAgentHookBirthProofObserver((o) => obs3.push(o))
  const run3 = prove({
    isPackaged: true,
    appVersion: '1.5.0',
    installId: 'consent-install-3',
    waitMs: 2_000,
    totalWaitMs: 2_500,
    fetchRollout: () => new Promise<{ ok: boolean }>(() => {})
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(run3.updateSettings).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2_500)
  await run3.proof
  expect(run3.updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'control' }
  })
  expect(obs3[0]?.detail).toEqual({ outcome: 'new', reason: 'clean', rollout_config: 'timeout' })
})
