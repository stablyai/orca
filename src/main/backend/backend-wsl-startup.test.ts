import { beforeEach, describe, expect, it, vi } from 'vitest'

// With ORCA_DESKTOP_CORE_OWNER=backend main skips its foundation; the backend core runs its WSL steps.
const { steps, gate } = vi.hoisted(() => {
  const steps: string[] = []
  return { steps, gate: { open: true, serving: true } }
})

vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => gate.open,
  wslHostsServing: () => gate.serving
}))
vi.mock('../wsl/filesystem/wsl-drive-unc-conversion-startup', () => ({
  runPendingWslDriveUncConversions: async (paths: {
    profileId: string
    onProgress?: () => void
  }) => {
    // Each conversion store reports progress through the backend's ping.
    paths.onProgress?.()
    steps.push(`unc:${paths.profileId}`)
  }
}))
vi.mock('../wsl/filesystem/wsl-mapped-drive-startup', () => ({
  loadWslMappedDriveStartup: async () => {
    steps.push('drive-answers')
    return async () => {
      steps.push('classify')
    }
  }
}))
vi.mock('../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup', () => ({
  loadWslMoveFenceAndMovedChats: async () => {
    steps.push('fence')
  }
}))
vi.mock('../persistence/moving-wsl-projects/startup/wsl-move-startup', () => ({
  // The backend's own cookie deps, which backend-wsl-move-cookies.test.ts runs through a real pass.
  startWslMoveStartup: async (
    _userDataPath: string,
    _store: unknown,
    cookies: { sessionsReady: () => boolean }
  ) => {
    steps.push(cookies.sessionsReady() ? 'move-startup:sessions' : 'move-startup')
  }
}))
vi.mock('../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: async () => {
    steps.push('store')
    return { store: {}, backend: 'sqlite', classification: 'established', migrated: false }
  }
}))
vi.mock('../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'p1' }, dataFile: 'd', stateDatabaseFile: 's' })
}))
vi.mock('../orca-profiles/cloud-auth/initialize-team-capabilities', () => ({
  initializeTeamCapabilities: async () => undefined
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  initOrcaProfilePaths: () => {},
  getProfileUserDataPath: () => '/profiles'
}))
vi.mock('../ssh/host-keys/ssh-host-key-store', () => ({ initSshHostKeyStoreFile: () => {} }))
vi.mock('../managed-server/activation/orcad-held-fence-tokens', () => ({
  initOrcadHeldFenceTokenFile: () => {}
}))
vi.mock('../orcad/profile-state/orcad-profile-state-telemetry', () => ({
  emitOrcadProfileStateAuthoritySelected: () => {}
}))
vi.mock('../orcad/orcad-served-profile', () => ({ recordOrcadServedProfile: () => {} }))

import {
  createOrcadProfileStateStartup,
  setDesktopCoreWslStartup
} from '../orcad/profile-state/orcad-profile-state-startup'
import { createBackendWslStartup } from './backend-wsl-startup'

const progress = (stage: string): void => {
  steps.push(`progress:${stage}`)
}
const backendCore = (): void =>
  setDesktopCoreWslStartup(createBackendWslStartup('/user-data', progress))

beforeEach(() => {
  steps.length = 0
  gate.open = true
  gate.serving = true
  setDesktopCoreWslStartup(undefined)
})

describe("the desktop backend core's WSL startup", () => {
  it("runs main's steps once each, in main's order around the store load", async () => {
    backendCore()
    await createOrcadProfileStateStartup('/user-data')
    // Each step re-arms the supervisor's no-progress kill before it starts.
    expect(steps).toEqual([
      'progress:wsl-drive-unc-conversion',
      'progress:wsl-drive-unc-conversion',
      'unc:p1',
      'drive-answers',
      'progress:wsl-move-fence',
      'fence',
      'store',
      'classify',
      'progress:wsl-move-startup',
      'move-startup'
    ])
    // An orcad core is not the desktop's: it runs none of them, but still reads the moved-chat
    // record, or its load sweeps could never run.
    steps.length = 0
    setDesktopCoreWslStartup(undefined)
    await createOrcadProfileStateStartup('/user-data')
    expect(steps).toEqual(['drive-answers', 'fence', 'store', 'classify'])
  })

  it("follows main's gates: serve-only skips conversions, a closed gate skips the move startup", async () => {
    backendCore()
    gate.open = false
    await createOrcadProfileStateStartup('/user-data')
    expect(steps.filter((step) => !step.startsWith('progress:'))).toEqual([
      'drive-answers',
      'fence',
      'store',
      'classify',
      'move-startup'
    ])
    steps.length = 0
    gate.serving = false
    await createOrcadProfileStateStartup('/user-data')
    expect(steps.filter((step) => !step.startsWith('progress:'))).toEqual([
      'drive-answers',
      'fence',
      'store',
      'classify'
    ])
  })
})
