import { expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import {
  installMappedDriveClassifierHarness,
  logonMaps,
  type RunResult,
  type WslSetup
} from './wsl-mapped-drive-classifier-test-harness'

const { readState, runProcess, saved, wsl } = vi.hoisted(() => ({
  readState: vi.fn(async (_distro: string): Promise<'running' | 'stopped'> => 'stopped'),
  runProcess: vi.fn(async (_request: { args: string[] }): Promise<RunResult> => ({
    code: 0,
    timedOut: false,
    stdout: ''
  })),
  // HKCU\Network\K\RemotePath.
  saved: { share: '' },
  wsl: ((): WslSetup => ({
    installation: 'present',
    distros: ['Ubuntu', 'Debian'],
    probe: null,
    registryReadable: true
  }))()
}))

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: readState
}))
vi.mock('../../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: (_root: number, path: string) =>
      saved.share && path === 'Network\\K'
        ? { RemotePath: { name: 'RemotePath', type: 1, value: saved.share } }
        : null
  })
}))
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: () => wsl.installation,
  readWslInstallation: async () => wsl.installation,
  wslServiceRegistryReadable: () => wsl.registryReadable
}))
vi.mock('../discovery/distro-catalog', () => ({ getCachedWslDistros: () => wsl.distros }))

const { classifierSays } = installMappedDriveClassifierHarness({ readState, runProcess, wsl })

// Ubuntu runs and Debian is stopped, so an allowed or held Ubuntu shows whether the name is trusted.
const UBUNTU = '\\\\wsl.localhost\\Ubuntu'
const DEBIAN = '\\\\wsl.localhost\\Debian'
const NAS = '\\\\nas\\projects'

it.each([
  // Windows now, saved mapping, last answer | name for moves and resumes | background reads
  [UBUNTU, DEBIAN, DEBIAN, UBUNTU, 'allowed'],
  [DEBIAN, UBUNTU, UBUNTU, DEBIAN, 'stopped'],
  [NAS, DEBIAN, DEBIAN, NAS, 'allowed'],
  ['C:\\work', DEBIAN, DEBIAN, 'this computer', 'allowed'],
  ['nothing', UBUNTU, null, UBUNTU, 'allowed'],
  ['nothing', DEBIAN, UBUNTU, DEBIAN, 'stopped'],
  ['nothing', NAS, DEBIAN, NAS, 'allowed'],
  ['nothing', null, DEBIAN, 'unknown', 'stopped'],
  ['nothing', null, null, 'unknown', 'allowed'],
  ['no answer', UBUNTU, null, 'unknown', 'unverifiable'],
  ['no answer', NAS, UBUNTU, 'unknown', 'unverifiable'],
  ['no answer', null, UBUNTU, 'unknown', 'unverifiable'],
  ['no answer', null, null, 'unknown', 'allowed'],
  ['no answer', NAS, null, 'unknown', 'allowed'],
  ["can't name it", UBUNTU, null, 'unknown', 'unverifiable'],
  ["can't name it", null, null, 'unknown', 'allowed'],
  ['no addon', DEBIAN, null, 'unknown', 'stopped'],
  ['no addon', UBUNTU, null, 'unknown', 'allowed'],
  ['no addon', null, DEBIAN, 'unknown', 'stopped'],
  ['no addon', null, null, 'unknown', 'allowed']
])('Windows: %s, saved: %s, last: %s -> %s, reads %s', async (now, saves, last, name, reads) => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  readState.mockImplementation(async (distro) => (distro === 'Ubuntu' ? 'running' : 'stopped'))
  saved.share = saves ?? ''
  classifierSays(saves ? `K||${saves}` : 'K|Network|')
  const answer = now === 'nothing' ? '' : now === "can't name it" ? null : now
  await logonMaps(now === 'no answer' || now === 'no addon' ? now : { K: answer })
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  lastKnown.seedWslMappedDriveAnswers(
    last ? [{ letter: 'K', share: last, at: 1, lookup: 'read' }] : []
  )
  const kinds = await import('./drive-letter-kinds')

  const named = (await kinds.classifyDriveLetters(['K'])).map(
    ({ share }) => share ?? 'this computer'
  )
  expect(named).toEqual(name === 'unknown' ? [] : [name])
  expect(kinds.settledDriveLetterKinds()).toHaveLength(named.length)
  // Moved chats and moves take the drive's distro from here, so a guess must never show up.
  if (now === 'no answer' || now === "can't name it" || now === 'no addon') {
    expect(lastKnown.wslMappedDriveLastKnownShare('K')?.share ?? null).toBeNull()
  }

  const gate = await import('./wsl-unc-access-gate')
  expect((await gate.blockedWslDistroForPath('K:\\src'))?.state ?? 'allowed').toBe(reads)
})
