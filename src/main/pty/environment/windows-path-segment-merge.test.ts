import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mergeWindowsPathSegments } from './windows-path-segment-merge'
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

it('keeps Registry search and child bounds stable across refreshes and an empty cache', () => {
  const persisted = [
    'C:\\tools',
    ...Array.from({ length: 400 }, (_, i) => `C:\\old\\${i}\\${'x'.repeat(80)}`),
    'D:\\Windows\\System32',
    'C:\\tail'
  ]
  for (const saved of [persisted, []]) {
    for (const hasOwnPath of [true, false]) {
      const env: NodeJS.ProcessEnv = hasOwnPath ? { Path: persisted.join(';') } : {}
      const source = { Path: persisted.join(';'), SystemRoot: 'D:\\Windows' }
      mergeWindowsPathSegments(env, saved, 'win32', source)
      const effective = env.Path ?? ''
      expect(effective.length).toBeLessThanOrEqual(30_720)
      expect(effective.split(';')[0]).toBe('C:\\tools')
      expect(effective.split(';')).toContain('D:\\Windows\\System32')
      expect(effective.split(';')).not.toContain('C:\\tail')
      const child = { ...source, ...env }
      expect(boundWindowsPathEnv(child, { platform: 'win32' })).toBe(false)
      mergeWindowsPathSegments(env, saved, 'win32', source)
      expect(env.Path).toBe(child.Path)
      expect(source.Path.length).toBeGreaterThan(32_767)
    }
  }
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
