import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mergeWindowsPathSegments } from './windows-path-segment-merge'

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
