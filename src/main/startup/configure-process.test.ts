import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { captureOrcaRootTraceAtEntry } from '../agent-hooks/installation/orca-root-trace'
import {
  configureOrcaUserDataPathEnv,
  patchPackagedProcessPath,
  shouldDisableHttp2ForElectronNetworking
} from './configure-process'
import { readActiveProfileId } from './network-compatibility/http1-compatibility-profile-state'

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/qa/user-data', getName: () => 'Orca' }
}))
vi.mock('../agent-hooks/installation/orca-root-trace', () => ({
  captureOrcaRootTraceAtEntry: vi.fn(),
  desktopOrcaEntryTraceInput: () => [[], []]
}))
vi.mock('./network-compatibility/http1-compatibility-profile-state', () => ({
  readActiveProfileId: vi.fn(),
  hasMissingProfileStateDatabaseWithRetainedAuthority: () => false,
  readPersistedHttp1CompatibilityMode: () => false
}))
vi.mock('./network-compatibility/http1-compatibility-marker', () => ({
  readHttp1CompatibilityMarker: () => null
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const originalPath = process.env.PATH
const originalPathCapital = process.env.Path

const originalUserDataPath = process.env.ORCA_USER_DATA_PATH

afterEach(() => {
  vi.mocked(readActiveProfileId).mockReset()
  vi.mocked(captureOrcaRootTraceAtEntry).mockReset()
  if (originalUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = originalUserDataPath
  }
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
  process.env.PATH = originalPath
  if (originalPathCapital === undefined) {
    delete process.env.Path
  } else {
    process.env.Path = originalPathCapital
  }
})

it('prepends Windows shims and appends npm, pnpm, and Yarn bins behind the inherited PATH', () => {
  const home = homedir()
  const system = 'C:\\Windows\\System32'
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  delete process.env.Path
  process.env.PATH = system

  patchPackagedProcessPath()

  const segments = (process.env.PATH ?? '').split(';')
  for (const shim of [join(home, '.volta', 'bin'), join(home, '.local', 'bin')]) {
    expect(segments.indexOf(shim)).toBeGreaterThan(-1)
    expect(segments.indexOf(shim)).toBeLessThan(segments.indexOf(system))
  }
  for (const fallback of [
    join(home, 'AppData', 'Roaming', 'npm'),
    join(home, 'AppData', 'Local', 'pnpm'),
    join(home, 'AppData', 'Local', 'Yarn', 'bin')
  ]) {
    expect(segments.indexOf(fallback)).toBeGreaterThan(segments.indexOf(system))
  }
})

it('a saved profile adds no entry probe: network setup reuses its index read', () => {
  vi.mocked(readActiveProfileId).mockReturnValue('local-default')
  configureOrcaUserDataPathEnv()
  shouldDisableHttp2ForElectronNetworking()
  expect(readActiveProfileId).toHaveBeenCalledTimes(1)
  expect(captureOrcaRootTraceAtEntry).not.toHaveBeenCalled()
})

it('a new profile still checks for Orca folders at entry', () => {
  vi.mocked(readActiveProfileId).mockReturnValue(undefined)
  configureOrcaUserDataPathEnv()
  expect(captureOrcaRootTraceAtEntry).toHaveBeenCalledTimes(1)
})
