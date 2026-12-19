import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  isAgentHookConsentProfile,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { updateSettings as applySettingsUpdate } from '../../persistence/applying-settings/settings-update'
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
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof,
  setAgentHookBirthProofObserver,
  startAgentHookBirthProof,
  type AgentHookBirthProofObservation,
  type BirthProofAdoptOptions,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { initializeAgentHookConsentTelemetry } from './install-telemetry'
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
  _resetAgentHookBirthProofForTests()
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
  adoptLoginShellHomes?: (
    options: BirthProofAdoptOptions
  ) => Promise<LoginShellAgentHomeAdoptResult>
  footprint?: () => Promise<LocalAgentHookFootprintResult>
  updateSettings?: () => unknown
  getSettings?: () => AgentHookConsentGlobalSettings | null | undefined
}

function createObservableBirthProofStore(homeDir: string, born = true) {
  const state = getDefaultPersistedState(homeDir)
  const published: Partial<GlobalSettings>[] = []
  const store: BirthProofStore = {
    profileBornThisLoad: born,
    updateSettings: (updates, options) =>
      applySettingsUpdate(
        {
          state,
          bumpLocalWorktreeScanGeneration: () => {},
          removeRetainedBlob: () => {},
          scheduleSave: () => {},
          notifySettingsChanged: (changed) => {
            published.push(changed)
          }
        },
        updates,
        options
      )
  }
  return { store, state, published }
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

  const { store, state, published } = createObservableBirthProofStore(home)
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
  expect(state.settings.agentHookAdmission).toEqual({ version: 2, state: 'new' })
  expect(published).toEqual([{ agentHookAdmission: { version: 2, state: 'new' } }])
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
  const { store, state, published } = createObservableBirthProofStore(
    makeTempDir('orca-birth-order-')
  )
  const proof = startAgentHookBirthProof(store, {
    active: true,
    isServeMode: false,
    rootTrace: 'absent',
    waitMs: 500,
    adoptLoginShellHomes: async () => {
      order.push('adopt')
      return 'adopted'
    },
    readFootprint: () => {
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
  expect(state.settings.agentHookAdmission).toEqual({ version: 2, state: 'new' })
  expect(published).toEqual([{ agentHookAdmission: { version: 2, state: 'new' } }])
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
    [{}, { outcome: 'new', reason: 'clean' }],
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

  // Throwing after settings already hold v2 new preserves the settled active gate and unknown outcome.
  let stored: AgentHookConsentGlobalSettings = {}
  const throwAfterMutate = await capture({
    getSettings: () => stored,
    updateSettings: () => {
      stored = { agentHookAdmission: { version: 2, state: 'new' } }
      throw Object.assign(new Error('readonly'), { code: 'EROFS' })
    }
  })
  expect(throwAfterMutate).toHaveLength(1)
  expect(throwAfterMutate[0]?.detail).toEqual({ outcome: 'unknown', reason: 'store_write_failed' })
  expect(throwAfterMutate[0]?.writeFailure?.error).toBeInstanceOf(Error)
  expect(isAgentHookConsentProfile(throwAfterMutate[0]?.settings, true)).toBe(true)
})
