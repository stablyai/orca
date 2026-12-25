import { describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'
import type * as ProcessHost from '@orca/process-host'
import {
  installMappedDriveClassifierHarness,
  logonMaps,
  type RunResult,
  type WslSetup
} from './wsl-mapped-drive-classifier-test-harness'

const { readState, runProcess, wsl } = vi.hoisted(() => {
  const setup: WslSetup = {
    installation: 'present',
    distros: ['Ubuntu', 'Debian'],
    probe: null,
    registryReadable: true
  }
  return {
    readState: vi.fn<(distro: string) => Promise<'running' | 'stopped'>>(),
    runProcess: vi.fn<(request: { args: string[] }) => Promise<RunResult>>(),
    wsl: setup
  }
})

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: readState
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess
}))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: () => wsl.installation,
  readWslInstallation: async () => wsl.installation,
  wslServiceRegistryReadable: () => wsl.registryReadable
}))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

installMappedDriveClassifierHarness({ readState, runProcess, wsl })

const UBUNTU = '\\\\wsl.localhost\\Ubuntu'
const DEBIAN = '\\\\wsl.localhost\\Debian'

/** The window restores a terminal on K:, whose saved answer an earlier run left; Ubuntu runs, Debian is stopped. */
async function restoreOnK(saved: string | null) {
  readState.mockImplementation(async (distro) => (distro === 'Ubuntu' ? 'running' : 'stopped'))
  const { seedWslMappedDriveAnswers } = await import('./wsl-mapped-drive-last-known')
  seedWslMappedDriveAnswers([{ letter: 'K', share: saved, at: 1, lookup: 'read' }])
  const { resolvePtySpawnStartupTarget } =
    await import('../../ipc/pty/host-env/spawn-startup-target')
  const sessionId = 'repo1::K:\\src@@pane1'
  const target = await resolvePtySpawnStartupTarget({
    worktreeId: 'repo1::K:\\src',
    cwd: 'K:\\src',
    sessionId,
    shellOverride: 'powershell.exe',
    projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
    preAdopted: false,
    getSettings: undefined,
    resolveStartupCwd: () => 'K:\\src',
    wslStartHold: { wslPassiveRestore: true, sessionId, isNewSession: false }
  })
  return target.cwd
}

describe('a restored terminal on a drive letter with a saved answer', () => {
  it.each([
    ['another distro', UBUNTU],
    ['no distro', null]
  ])('is held when the letter now leads to a stopped distro, not %s', async (_was, saved) => {
    await logonMaps({ K: DEBIAN })
    await expect(restoreOnK(saved)).rejects.toThrow('terminal_held_wsl_distro_stopped:Debian')
  })

  it('is held while Windows gives no answer for a letter last known in WSL', async () => {
    await logonMaps('no answer')
    await expect(restoreOnK(UBUNTU)).rejects.toThrow('terminal_held_wsl_distro_unverifiable:Ubuntu')
  })

  it.each([
    ['its distro runs', UBUNTU, { K: UBUNTU }],
    ['it now leads to a network share', DEBIAN, { K: '\\\\nas\\projects' }],
    ['Windows gives no answer for a letter never in WSL', null, 'no answer' as const]
  ])('starts when %s', async (_when, saved, maps) => {
    await logonMaps(maps)
    await expect(restoreOnK(saved)).resolves.toBe('K:\\src')
  })
})
