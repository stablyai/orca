import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { isAgentHookConsentProfile } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprint
} from './local-agent-hook-footprint'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof-pending'
import {
  ensureAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  startAgentHookBirthProof
} from './agent-hook-birth-proof'
import {
  captureOrcaRootTraceAtEntry,
  knownOrcaAccountRoots,
  orcaRootTraceAtEntry,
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
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function prove(input: {
  born?: boolean
  active?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  adoptLoginShellHomes?: () => Promise<void>
  footprint?: () => Promise<LocalAgentHookFootprint>
}) {
  const updateSettings = vi.fn()
  const readFootprint = vi.fn(
    () => input.footprint?.() ?? Promise.resolve<LocalAgentHookFootprint>('absent')
  )
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: input.born ?? true, updateSettings },
    {
      active: input.active ?? true,
      rootTrace: input.rootTrace ?? 'absent',
      waitMs: input.waitMs ?? 50,
      adoptLoginShellHomes: input.adoptLoginShellHomes,
      readFootprint
    }
  )
  return { proof, updateSettings, readFootprint }
}

it('never starts the check in a server process, which captures no trace of its own', () => {
  // Default switch-off capture also leaves entry trace untouched.
  const dir = makeTempDir('orca-birth-off-')
  captureOrcaRootTraceAtEntry([join(dir, 'missing')], [])
  expect(orcaRootTraceAtEntry()).toBe('unknown')

  const updateSettings = vi.fn()
  const readFootprint = vi.fn(() => Promise.resolve<LocalAgentHookFootprint>('absent'))
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettings },
    { active: true, readFootprint }
  )
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
})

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
      rootTrace: 'absent',
      waitMs: 500,
      readFootprint: ({ timeoutMs }) =>
        readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux', timeoutMs })
    }
  )
  await proof
  expect(updateSettings).not.toHaveBeenCalled()
})

it.each([
  ['a saved profile', { born: false }],
  ['a build with consent off', { active: false }],
  ['an Orca folder that already has content', { rootTrace: 'present' as const }],
  ['an Orca folder that cannot be read', { rootTrace: 'unknown' as const }]
])('keeps %s on the default route without waiting or reading', (_name, input) => {
  const { proof, updateSettings, readFootprint } = prove(input)
  expect(proof).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
})

it.each([
  ['an existing hook', () => Promise.resolve<LocalAgentHookFootprint>('present')],
  ['an unreadable agent config', () => Promise.resolve<LocalAgentHookFootprint>('unknown')],
  ['a failed read', () => Promise.reject<LocalAgentHookFootprint>(new Error('read failed'))],
  ['a read that never finishes', () => new Promise<LocalAgentHookFootprint>(() => {})]
])('records nothing after %s', async (_name, footprint) => {
  const { proof, updateSettings } = prove({ footprint })
  await proof
  expect(updateSettings).not.toHaveBeenCalled()
})

it('runs with switch off by default, doing no read and writing nothing', () => {
  const updateSettings = vi.fn()
  const readFootprint = vi.fn(() => Promise.resolve<LocalAgentHookFootprint>('absent'))
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettings },
    { rootTrace: 'absent', readFootprint }
  )
  expect(proof).toBeNull()
  expect(ensureAgentHookBirthProof({ profileBornThisLoad: true, updateSettings })).toBeNull()
  expect(readFootprint).not.toHaveBeenCalled()
  expect(updateSettings).not.toHaveBeenCalled()
  expect(isAgentHookConsentProfile({ agentHookAdmission: { version: 2, state: 'new' } })).toBe(
    false
  )
  expect(isAgentHookConsentProfile({ agentHookAdmission: { version: 1, state: 'new' } })).toBe(
    false
  )
})

it('treats every Orca data root and saved-profile marker as a trace', () => {
  const base = makeTempDir('orca-root-traces-')
  const cases: {
    label: string
    create: (home: string, userData: string, xdgCfg: string, xdgData: string) => void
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
    }
  ]

  for (const [index, entry] of cases.entries()) {
    const scope = join(base, `case-${index}`)
    const home = join(scope, 'home')
    const userData = join(scope, 'user-data')
    const xdgCfg = join(scope, 'xdg-cfg')
    const xdgData = join(scope, 'xdg-data')
    mkdirSync(userData, { recursive: true })
    mkdirSync(join(home, '.orca'), { recursive: true })
    mkdirSync(join(home, '.orca-remote'), { recursive: true })
    mkdirSync(join(home, '.config', 'orca'), { recursive: true })
    mkdirSync(join(home, '.local', 'share', 'Orca'), { recursive: true })
    mkdirSync(join(home, 'Library', 'Application Support', 'orca-dev'), { recursive: true })
    mkdirSync(join(xdgCfg, 'orca-dev-wt'), { recursive: true })
    mkdirSync(join(xdgData, 'orca'), { recursive: true })
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: xdgCfg, XDG_DATA_HOME: xdgData }
    const roots = [userData, ...knownOrcaAccountRoots(home, env)]
    const markers = savedOrcaProfileMarkers(userData)
    expect(readOrcaRootTrace(roots, markers, true), `empty before ${entry.label}`).toBe('absent')
    entry.create(home, userData, xdgCfg, xdgData)
    expect(readOrcaRootTrace(roots, markers, true), `trace for ${entry.label}`).toBe('present')
  }

  // Without listing (Windows), an existing folder counts as a trace even when empty.
  const winEmpty = join(base, 'win-empty')
  const winFile = join(base, 'win-file')
  mkdirSync(winEmpty)
  writeFileSync(winFile, '')
  expect(readOrcaRootTrace([join(base, 'missing'), join(winFile, 'child')], [], false)).toBe(
    'absent'
  )
  expect(readOrcaRootTrace([join(base, 'missing'), winEmpty], [], false)).toBe('present')
})

it('adopts login-shell agent homes before reading footprint and waits before starting hooks', async () => {
  const order: string[] = []
  let releaseRead!: (value: LocalAgentHookFootprint) => void
  const { proof, updateSettings } = prove({
    waitMs: 500,
    adoptLoginShellHomes: async () => {
      order.push('adopt')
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
  // Give adopt microtask a turn; read starts after adopt, and hooks still wait.
  await Promise.resolve()
  await Promise.resolve()
  expect(order).toEqual(['adopt', 'read'])
  releaseRead('absent')
  await proof
  await Promise.resolve()
  expect(order).toEqual(['adopt', 'read', 'hooks'])
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentHookAdmission: { version: 2, state: 'new' }
  })
})

it('still lets hook setup start when saving the new-profile record fails', async () => {
  const proof = startAgentHookBirthProof(
    {
      profileBornThisLoad: true,
      updateSettings: () => {
        throw new Error('disk full')
      }
    },
    {
      active: true,
      rootTrace: 'absent',
      waitMs: 50,
      readFootprint: () => Promise.resolve('absent')
    }
  )
  await expect(proof).resolves.toBeUndefined()
  expect(pendingAgentHookBirthProof()).toBeNull()
})
