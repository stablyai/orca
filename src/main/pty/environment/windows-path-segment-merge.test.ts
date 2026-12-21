import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { mergeWindowsPathSegments } from './windows-path-segment-merge'
import {
  applyWindowsAppPath,
  createWindowsAppPathSnapshot,
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath,
  withWindowsDiscoveryPath
} from './windows-app-path'
import { boundWindowsPathEnv } from '../../../shared/shell/launch/windows-path-budget'

it('keeps append-only seeds behind the persisted PATH and other injected entries first (#64287)', () => {
  const home = homedir()
  const volta = join(home, '.volta', 'bin')
  const npmBin = join(home, 'AppData', 'Roaming', 'npm')
  const localBin = join(home, '.local', 'bin')
  const system = 'C:\\Windows\\System32'
  const env: NodeJS.ProcessEnv = { PATH: [volta, npmBin, system].join(';') }

  mergeWindowsPathSegments(env, [system, localBin], 'win32', env)

  expect(env.PATH?.split(';')).toEqual([volta, system, localBin, npmBin])
})

it('scrubs inherited and Registry shims before fitting without consuming cleanup metadata', () => {
  const valid = `C:\\tools;${'x'.repeat(30_703)};C:\\tail`
  const legacy = 'C:\\old\\orca-terminal-attribution\\win32'
  const custom = 'C:\\retired-custom'
  const env = { Path: [legacy, valid, custom].join(';'), KEEP: 'yes' }
  const source = { ORCA_ATTRIBUTION_SHIM_DIR: custom }
  mergeWindowsPathSegments(env, [legacy, ...valid.split(';'), custom], 'win32', source)
  expect(env.Path).toBe(valid)
  expect(env.Path.length).toBe(30_720)
  expect(env.KEEP).toBe('yes')
  expect(source.ORCA_ATTRIBUTION_SHIM_DIR).toBe(custom)
})

it('shares startup and hydration seed loss with Registry recovery without reviving removed paths', () => {
  vi.stubEnv('FNM_DIR', 'C:/orca-test-fnm')
  try {
    const seed = join('C:/orca-test-fnm', 'aliases', 'default')
    const base = 'x'.repeat(30_700)
    const pressure = [base, `C:/temporary/${'x'.repeat(180)}`]
    const options = { platform: 'win32' as const }
    const startup = (): { PATH: string } => {
      const env = { PATH: base }
      applyWindowsAppPath(env, `${env.PATH};${seed}`, { ...options, lowPrioritySegments: [seed] })
      expect(env.PATH).toBe(base)
      return env
    }
    const env = startup()
    mergeWindowsPathSegments(env, pressure, 'win32', {})
    expect(env.PATH).toBe(base)
    const unrelated = { ...env }
    const resized = ['C:/replacement-directory', base]
    const snapshot = createWindowsAppPathSnapshot(env)
    mergeWindowsPathSegments(snapshot, resized, 'win32', {})
    expect(snapshot.PATH).toBe(`C:/replacement-directory;${seed}`)
    expect(env.PATH).toBe(base)
    mergeWindowsPathSegments(env, resized, 'win32', {})
    expect(env.PATH).toBe(`C:/replacement-directory;${seed}`)
    expect(boundWindowsPathEnv({ ...env }, options)).toBe(false)
    mergeWindowsPathSegments(unrelated, resized, 'win32', env)
    expect(unrelated.PATH).toBe('C:/replacement-directory')

    env.PATH = 'C:/tools'
    mergeWindowsPathSegments(env, ['C:/tools'], 'win32', {})
    expect(env.PATH).toBe('C:/tools')
    const edited = startup()
    Object.assign(edited, { PATH: '%B%', B: base })
    mergeWindowsPathSegments(edited, resized, 'win32', {})
    expect(edited.PATH).toBe('C:/replacement-directory')

    for (const spelling of [seed, '"C:/ORCA-TEST-FNM/ALIASES/DEFAULT/"']) {
      const userOwned = startup()
      mergeWindowsPathSegments(userOwned, [...pressure, spelling], 'win32', {})
      mergeWindowsPathSegments(userOwned, resized, 'win32', {})
      expect(userOwned.PATH).toBe('C:/replacement-directory')
    }
    const normalized = { PATH: `${'%S%'.repeat(10_233)}x`, S: '' }
    applyWindowsAppPath(normalized, `${normalized.PATH};${seed}`, {
      ...options,
      lowPrioritySegments: [seed]
    })
    mergeWindowsPathSegments(normalized, ['C:/replacement-directory'], 'win32', {})
    expect(normalized.PATH).toBe(`x;C:/replacement-directory;${seed}`)
    const retired = { PATH: base, ORCA_ATTRIBUTION_SHIM_DIR: seed }
    applyWindowsAppPath(retired, `${retired.PATH};${seed}`, {
      ...options,
      lowPrioritySegments: [seed]
    })
    applyWindowsAppPath(retired, 'C:/profile', options)
    expect(retired.PATH).toBe('C:/profile')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('preserves full unbudgeted discovery PATH across snapshots while keeping child PATH bounded', () => {
  const tailDir = 'C:\\tail-agent\\bin'
  const longPersisted = [
    ...Array.from(
      { length: 340 },
      (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
    ),
    tailDir
  ]
  const env: NodeJS.ProcessEnv = { Path: 'C:\\Windows\\System32' }
  mergeWindowsPathSegments(env, longPersisted, 'win32', env)

  expect(env.Path?.length).toBeLessThanOrEqual(30_720)
  expect(env.Path?.split(';')).not.toContain(tailDir)
  expect(readWindowsDiscoveryPath(env, 'win32')?.split(';')).toContain(tailDir)

  const discoveryEnv = withWindowsDiscoveryPath(env, 'win32')
  expect(discoveryEnv).not.toBe(env)
  expect(discoveryEnv?.Path?.split(';')).toContain(tailDir)
  expect(env.Path?.length).toBeLessThanOrEqual(30_720)

  const copied: Record<string, string | undefined> = { PATH: env.Path, OTHER: '1' }
  inheritWindowsDiscoveryPath(env, copied, 'win32')
  expect(readWindowsDiscoveryPath(copied, 'win32')?.split(';')).toContain(tailDir)

  const overridden: Record<string, string | undefined> = { PATH: 'C:\\custom-only' }
  inheritWindowsDiscoveryPath(env, overridden, 'win32')
  expect(readWindowsDiscoveryPath(overridden, 'win32')).toBe('C:\\custom-only')

  const dualShadowed: Record<string, string | undefined> = { Path: env.Path, PATH: 'C:\\override' }
  inheritWindowsDiscoveryPath(env, dualShadowed, 'win32')
  expect(readWindowsDiscoveryPath(dualShadowed, 'win32')).toBe('C:\\override')

  const dualLong: NodeJS.ProcessEnv = { Path: 'C:\\short', PATH: longPersisted.join(';') }
  applyWindowsAppPath(dualLong, undefined, { platform: 'win32' })
  expect((dualLong.PATH ?? '').length).toBeLessThanOrEqual(30_720)
  expect(readWindowsDiscoveryPath(dualLong, 'win32')?.split(';')).toContain(tailDir)

  mergeWindowsPathSegments(env, ['C:\\Windows\\System32', 'C:\\short'], 'win32', env)
  expect(readWindowsDiscoveryPath(env, 'win32')?.split(';')).not.toContain(tailDir)
})
