import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mergeWindowsPathSegments } from './windows-path-segment-merge'
import {
  WINDOWS_SAFE_PATH_MAX_CHARS,
  normalizeWindowsPathSegmentKey
} from '../../../shared/shell/launch/windows-path-budget'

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

it('bounds oversized merged Windows PATHs, dropping append-only seeds before high-priority entries', () => {
  const home = homedir()
  const volta = join(home, '.volta', 'bin')
  const npmBin = join(home, 'AppData', 'Roaming', 'npm')
  const system = 'C:\\Windows\\System32'
  const persisted = [system]
  let len = system.length
  let i = 0
  while (len < 33_000) {
    const entry = `C:\\StaleTool\\Dir_${String(i++).padStart(4, '0')}_${'x'.repeat(60)}`
    persisted.push(entry)
    len += entry.length + 1
  }
  const env: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    PATH: [volta, npmBin, system].join(';')
  }

  mergeWindowsPathSegments(env, persisted, 'win32', env)

  expect(env.PATH!.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  const segments = env.PATH!.split(';')
  expect(segments).toContain(volta)
  expect(segments).toContain(system)
  expect(segments).not.toContain(npmBin)
})

it('excludes confirmed-missing inherited copies without dropping unrelated injected entries', () => {
  const missing = 'C:\\Gone\\Tool\\'
  const injected = 'C:\\Custom\\Bin'
  const system = 'C:\\Windows\\System32'
  const env: NodeJS.ProcessEnv = { PATH: [missing, injected, system].join(';') }
  const excluded = new Set([normalizeWindowsPathSegmentKey('c:/gone/tool')])

  mergeWindowsPathSegments(env, [system], 'win32', env, excluded)

  expect(env.PATH?.split(';')).toEqual([injected, system])
})

it('preserves drive-relative C:, drive root C:\\, and root-relative \\ distinctly', () => {
  const env: NodeJS.ProcessEnv = { PATH: ['C:', 'C:\\', '\\'].join(';') }

  mergeWindowsPathSegments(env, ['C:\\', 'C:', '\\'], 'win32', env)

  expect(env.PATH?.split(';')).toEqual(['C:\\', 'C:', '\\'])
})

it('filters expanded retired shims from persisted Registry entries before the destructive fit', () => {
  const system = 'C:\\Windows\\System32'
  const layoutShim = '%LOCALAPPDATA%\\orca-terminal-attribution\\win32'
  const customShim = 'C:\\Legacy\\CustomAttributionShim'
  const trailingDir = 'C:\\Tools\\KeepMe\\bin'
  const fillerPrefix = 'C:\\Fill\\'
  const filler = `${fillerPrefix}${'x'.repeat(WINDOWS_SAFE_PATH_MAX_CHARS - system.length - trailingDir.length - fillerPrefix.length - 2)}`
  const env: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    PATH: system
  }

  mergeWindowsPathSegments(
    env,
    [system, layoutShim, customShim, filler, trailingDir],
    'win32',
    env,
    undefined,
    [customShim]
  )

  const entries = env.PATH!.split(';')
  expect(entries).not.toContain(layoutShim)
  expect(entries).not.toContain(customShim)
  expect(entries).toContain(trailingDir)
  expect(env.PATH!.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
})

it('does not demote user-positioned persisted PATH entries that match append-only seeds', () => {
  const home = homedir()
  const system = 'C:\\Windows\\System32'
  const npmBin = join(home, 'AppData', 'Roaming', 'npm')
  const pnpmBin = join(home, 'AppData', 'Local', 'pnpm')
  const staleTail = 'C:\\StaleTool\\TrailingEntry'
  const fillerPrefix = 'C:\\Fill\\'
  const fillerLen =
    WINDOWS_SAFE_PATH_MAX_CHARS + 10 - (system.length + npmBin.length + staleTail.length + 3)
  const filler = `${fillerPrefix}${'x'.repeat(fillerLen - fillerPrefix.length)}`
  const env: NodeJS.ProcessEnv = {
    SystemRoot: 'C:\\Windows',
    PATH: [pnpmBin, system].join(';')
  }

  mergeWindowsPathSegments(env, [system, npmBin, filler, staleTail], 'win32', env)

  expect(env.PATH!.length).toBeLessThanOrEqual(WINDOWS_SAFE_PATH_MAX_CHARS)
  expect(env.PATH!.split(';')).toEqual([system, npmBin, filler])
})
