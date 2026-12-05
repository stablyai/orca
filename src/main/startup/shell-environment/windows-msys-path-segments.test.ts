import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  _resetHydrateShellPathCache,
  configureWindowsShellPathHydration,
  mergePathSegments
} from './hydrate-shell-path'
import { moveMsysSegmentsLast, resolveGitInstallRoot } from './windows-msys-path-segments'
import { mergeWindowsPathSegments } from '../../pty/environment/windows-path-segment-merge'

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const SYSTEM32 = 'C:\\WINDOWS\\system32'

// Login-shell order from a Git Bash probe: MSYS directories first, then the inherited PATH.
const LOGIN_SHELL_PATH = [
  'C:\\Users\\dev\\bin',
  'C:\\Program Files\\Git\\mingw64\\bin',
  'C:\\Program Files\\Git\\usr\\local\\bin',
  'C:\\Program Files\\Git\\usr\\bin',
  'C:\\Program Files\\Git\\usr\\bin\\vendor_perl',
  'C:\\Users\\dev\\.local\\bin',
  SYSTEM32,
  'C:\\WINDOWS',
  'C:\\Program Files\\Git\\cmd'
]

it('finds the Git install root from either bash.exe launcher', () => {
  expect(resolveGitInstallRoot(GIT_BASH)).toBe('C:\\Program Files\\Git')
  expect(resolveGitInstallRoot('C:\\Git\\usr\\bin\\bash.exe')).toBe('C:\\Git')
  expect(resolveGitInstallRoot('C:\\msys64\\usr\\bin\\sh.exe')).toBeNull()
})

it('puts MSYS directories after every Windows directory', () => {
  expect(moveMsysSegmentsLast(LOGIN_SHELL_PATH, GIT_BASH)).toEqual([
    'C:\\Users\\dev\\bin',
    'C:\\Users\\dev\\.local\\bin',
    SYSTEM32,
    'C:\\WINDOWS',
    'C:\\Program Files\\Git\\cmd',
    'C:\\Program Files\\Git\\mingw64\\bin',
    'C:\\Program Files\\Git\\usr\\local\\bin',
    'C:\\Program Files\\Git\\usr\\bin',
    'C:\\Program Files\\Git\\usr\\bin\\vendor_perl'
  ])
})

it('keeps MSYS directories behind the saved PATH it merges into a Git Bash capture', () => {
  // Agent launches and terminals merge the saved PATH, which ranks unsaved profile entries first.
  const env = { Path: LOGIN_SHELL_PATH.join(';') }
  const saved = [SYSTEM32, 'C:\\WINDOWS', 'C:\\Program Files\\Git\\cmd']
  mergeWindowsPathSegments(env, saved, 'win32', {}, GIT_BASH)
  const segments = env.Path.split(';')
  expect(segments[0]).toBe('C:\\Users\\dev\\bin')
  expect(segments.indexOf(SYSTEM32)).toBeLessThan(
    segments.indexOf('C:\\Program Files\\Git\\usr\\bin')
  )
})

it('leaves the order alone when no Git Bash install is known', () => {
  expect(moveMsysSegmentsLast(LOGIN_SHELL_PATH, null)).toEqual(LOGIN_SHELL_PATH)
})

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const launchPath = process.env.PATH

beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  process.env.PATH = launchPath
  _resetHydrateShellPathCache()
})

it('keeps System32 ahead of Git usr\\bin in the merged process PATH while adding profile directories', () => {
  process.env.PATH = [SYSTEM32, 'C:\\WINDOWS'].join(';')
  configureWindowsShellPathHydration('bash.exe', GIT_BASH)

  const added = mergePathSegments(LOGIN_SHELL_PATH)

  const merged = process.env.PATH!.split(';')
  expect(merged.indexOf(SYSTEM32)).toBeLessThan(merged.indexOf('C:\\Program Files\\Git\\usr\\bin'))
  expect(merged.indexOf('C:\\Users\\dev\\.local\\bin')).toBeLessThan(merged.indexOf(SYSTEM32))
  expect(added).toContain('C:\\Users\\dev\\.local\\bin')
  expect(merged).toContain('C:\\Program Files\\Git\\usr\\bin')
})
