import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import { logonMaps } from '../../wsl/filesystem/wsl-mapped-drive-classifier-test-harness'

// A backend or orcad core (ORCA_DESKTOP_CORE_OWNER=backend) loads its store here, not in main.
const { runProcess, storeLoad } = vi.hoisted(() => ({
  runProcess: vi.fn(async (_request: { args: string[] }) => ({
    code: 0,
    timedOut: false,
    stdout: ''
  })),
  storeLoad: vi.fn()
}))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))
vi.mock('../../wsl/discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  readWslInstallation: async () => 'present',
  wslServiceRegistryReadable: () => true
}))
vi.mock('../../wsl/discovery/distro-catalog', () => ({ getCachedWslDistros: () => ['Ubuntu'] }))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: storeLoad
}))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'p1' }, dataFile: 'd', stateDatabaseFile: 's' })
}))
vi.mock('../../orca-profiles/cloud-auth/initialize-team-capabilities', () => ({
  initializeTeamCapabilities: async () => undefined
}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({ initOrcaProfilePaths: () => {} }))
vi.mock('../../ssh/host-keys/ssh-host-key-store', () => ({ initSshHostKeyStoreFile: () => {} }))
vi.mock('../../managed-server/activation/orcad-held-fence-tokens', () => ({
  initOrcadHeldFenceTokenFile: () => {}
}))
vi.mock('./orcad-profile-state-telemetry', () => ({
  emitOrcadProfileStateAuthoritySelected: () => {}
}))
vi.mock('../orcad-served-profile', () => ({ recordOrcadServedProfile: () => {} }))

const platform = process.platform
const SHARE = '\\\\wsl.localhost\\orca-qa-own'
let userData = ''

beforeEach(async () => {
  vi.resetModules()
  runProcess.mockReset()
  storeLoad.mockReset()
  await logonMaps({})
  Object.defineProperty(process, 'platform', { value: 'win32' })
  userData = await mkdtemp(join(tmpdir(), 'orcad-wsl-drives-'))
  // Answers an earlier launch saved: L in WSL, D outside it (long enough ago to recheck).
  await writeFile(
    join(userData, 'wsl-mapped-drive-answers.json'),
    JSON.stringify({
      version: 1,
      answers: [
        { letter: 'L', share: SHARE, at: 1, lookup: 'read' },
        { letter: 'D', share: null, at: 1, lookup: 'read' }
      ]
    })
  )
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  await rm(userData, { recursive: true, force: true })
})

describe("a backend or orcad core's store startup, on Windows", () => {
  it('seeds saved drive answers before the store, installs the checks, then classifies', async () => {
    const gate = await import('../../wsl/filesystem/wsl-unc-access-gate')
    const store = {
      getRepos: () => [{ path: 'M:\\src\\app' }],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({})
    }
    let seededBeforeStore: string | null = null
    storeLoad.mockImplementation(async () => {
      seededBeforeStore = gate.wslDistroForPath('L:\\src\\app')
      return { store, backend: 'sqlite', classification: 'established', migrated: false }
    })
    runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout: `M||${SHARE}\nD||${SHARE}` })
    const { createOrcadProfileStateStartup } = await import('./orcad-profile-state-startup')
    await createOrcadProfileStateStartup(userData)
    expect(seededBeforeStore).toBe('orca-qa-own')
    // The store's own project drives were classified before startup returned.
    expect(gate.wslDistroForPath('M:\\src\\app')).toBe('orca-qa-own')
    // The gate's checks are installed: a drive saved outside WSL is rechecked in the background.
    expect(gate.wslDistroForPath('D:\\src\\app')).toBeNull()
    await vi.waitFor(() => expect(gate.wslDistroForPath('D:\\src\\app')).toBe('orca-qa-own'))
  })

  it('still waits on project drives when the terminal tabs cannot be read', async () => {
    const gate = await import('../../wsl/filesystem/wsl-unc-access-gate')
    // Silences the expected skip warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = {
      getRepos: () => [{ path: 'M:\\src\\app' }],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => {
        throw new Error('unreadable session')
      }
    }
    storeLoad.mockResolvedValue({ store, backend: 'sqlite', classification: 'established' })
    runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout: `M||${SHARE}` })
    const { createOrcadProfileStateStartup } = await import('./orcad-profile-state-startup')
    await createOrcadProfileStateStartup(userData)
    // M: had no saved answer, so only the waited classification can gate it.
    await expect(gate.assertWslUncPathRunning('M:\\src\\app')).rejects.toBeInstanceOf(
      gate.WslDistroStoppedError
    )
    warn.mockRestore()
  })

  it('fails startup when the projects cannot be read, rather than leave them ungated', async () => {
    const store = {
      getRepos: () => {
        throw new Error('unreadable repos')
      },
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({})
    }
    storeLoad.mockResolvedValue({ store, backend: 'sqlite', classification: 'established' })
    const { createOrcadProfileStateStartup } = await import('./orcad-profile-state-startup')
    await expect(createOrcadProfileStateStartup(userData)).rejects.toThrow('unreadable repos')
  })
})
