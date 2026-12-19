import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { adoptLoginShellAgentHomesForBirthProof } from './agent-home-login-shell'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprint
} from './local-agent-hook-footprint'
import {
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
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
import { buildPtyHostEnv } from '../../ipc/pty/host-env/assembly'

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
}

function prove(input: ProveInput) {
  const updateSettings = vi.fn()
  const readFootprint = vi.fn(
    () => input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprint>('absent')
  )
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: input.born ?? true, updateSettings },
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
    agentHookAdmission: { version: 2, state: 'new' }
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
  ['a failed login-shell adoption', { adoptLoginShellHomes: () => Promise.resolve(false) }],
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
  'treats failing or timed-out login-shell adoption probes as unknown and never mutates env late',
  async () => {
    const dir = makeTempDir('orca-birth-shell-')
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

it('adopts login-shell homes before reading footprint and holds local PTY assembly until settled', async () => {
  const dir = makeTempDir('orca-birth-order-')
  const order: string[] = []
  let releaseRead!: (value: LocalAgentHookFootprint) => void
  const { proof, updateSettings } = prove({
    waitMs: 500,
    adoptLoginShellHomes: async () => {
      order.push('adopt')
      return true
    },
    footprint: () => {
      order.push('read')
      return new Promise<LocalAgentHookFootprint>((resolve) => {
        releaseRead = resolve
      })
    }
  })
  runAfterAgentHookBirthProof(proof, () => {
    order.push('hooks')
  })

  // WSL guest-only launches skip the wait; WSL launches that write Windows Pi/OMP extensions wait.
  const wslEnv: Record<string, string> = { HOME: dir, PATH: '' }
  const wslBuilt = buildPtyHostEnv('pty-wsl', wslEnv, {
    isPackaged: false,
    userDataPath: join(dir, 'ud'),
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: true,
    launchAgent: 'claude',
    isWsl: true
  })
  expect(wslBuilt).toBe(wslEnv)

  const wslWindowsPiDir = join(dir, 'win-pi')
  const wslPiEnv: Record<string, string> = {
    HOME: dir,
    PATH: '',
    PI_CODING_AGENT_DIR: wslWindowsPiDir
  }
  const wslPiBuilt = buildPtyHostEnv('pty-wsl-pi', wslPiEnv, {
    isPackaged: false,
    userDataPath: join(dir, 'ud'),
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: true,
    launchAgent: 'pi',
    isWsl: true
  })
  expect(wslPiBuilt).toBeInstanceOf(Promise)
  expect(existsSync(join(wslWindowsPiDir, 'extensions'))).toBe(false)
  const wslPiDone = Promise.resolve(wslPiBuilt).then(() => {
    order.push('wsl-win-pi')
  })

  const localEnv: Record<string, string> = { HOME: dir, PATH: '' }
  const localBuilt = buildPtyHostEnv('pty-local', localEnv, {
    isPackaged: false,
    userDataPath: join(dir, 'ud'),
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: false
  })
  expect(localBuilt).toBeInstanceOf(Promise)
  let localSettled = false
  const localDone = Promise.resolve(localBuilt).then(() => {
    localSettled = true
    order.push('local-pty')
  })

  await Promise.resolve()
  await Promise.resolve()
  expect(order).toEqual(['adopt', 'read'])
  expect(localSettled).toBe(false)
  expect(existsSync(join(wslWindowsPiDir, 'extensions'))).toBe(false)

  releaseRead('absent')
  await proof
  await wslPiDone
  await localDone
  expect(existsSync(join(wslWindowsPiDir, 'extensions'))).toBe(true)
  expect(order).toEqual(['adopt', 'read', 'hooks', 'wsl-win-pi', 'local-pty'])
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new' }
  })

  // With no pending check, local buildPtyHostEnv stays synchronous.
  const syncEnv: Record<string, string> = { HOME: dir, PATH: '' }
  const syncBuilt = buildPtyHostEnv('pty-sync', syncEnv, {
    isPackaged: false,
    userDataPath: join(dir, 'ud'),
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: false
  })
  expect(syncBuilt).toBe(syncEnv)
})
