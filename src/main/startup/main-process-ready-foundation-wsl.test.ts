import { beforeEach, describe, expect, it, vi } from 'vitest'

// Stops the foundation right after the mapped drive load, so nothing past it runs.
const STOP = new Error('stop after the mapped drive load')
const fixture = vi.hoisted(() => ({
  state: { isServeMode: false, devInstanceIdentity: { appName: 'Orca', appUserModelId: 'orca' } },
  loadWslMappedDriveStartup: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    on: vi.fn(),
    setName: vi.fn(),
    setAppUserModelId: vi.fn(),
    isPackaged: false,
    getVersion: () => '1.0.0',
    commandLine: { hasSwitch: () => false },
    dock: { setBadge: vi.fn() }
  },
  session: { defaultSession: {} }
}))
vi.mock('./main-process-state', () => ({ mainProcessState: fixture.state }))
vi.mock('../wsl/filesystem/wsl-mapped-drive-startup', () => ({
  loadWslMappedDriveStartup: fixture.loadWslMappedDriveStartup
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => false,
  wslHostsServing: () => false
}))
vi.mock('../orca-profiles/profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { id: 'profile' }, profileDirectory: '/profile' })
}))
vi.mock('../orca-profiles/cloud-auth/initialize-team-capabilities', () => ({
  initializeTeamCapabilities: async () => {}
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/profile-data'
}))
vi.mock('../browser/client-hosts/lifecycle/browser-client-host-id', () => ({
  initializeBrowserClientHostId: () => {}
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/user-data' })
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/user-data'
}))
vi.mock('../hang-watchdog/previous-hang-detection', () => ({
  preservePreviousHangDetection: () => {}
}))
vi.mock('../hang-watchdog/main-thread-hang-watchdog', () => ({
  installMainThreadHangWatchdog: () => ({})
}))
vi.mock('../network/electron-proxy-request-guard', () => ({
  installElectronProxyRequestGuard: () => {}
}))
vi.mock('../menu/macos-menu-dead-key', () => ({ configureMacMenuDeadKeyGuard: () => {} }))
vi.mock('../window/activation/foreground-activation-policy', () => ({
  applyBackgroundActivationPolicy: () => {},
  isBackgroundLaunch: () => true
}))
vi.mock('./gpu-recovery/gpu-lifecycle', () => ({ updateGpuAccelerationAboutPanel: () => {} }))
vi.mock('./diagnostics/startup-diagnostics', () => ({ logStartupMilestone: () => {} }))
vi.mock('../host/serve-keychain-guard', () => ({
  withholdUnreachableKeychainForServe: async () => {}
}))

import { initializeReadyFoundation } from './main-process-ready-foundation'

describe('the ready foundation’s WSL mapped drive load', () => {
  beforeEach(() => {
    fixture.loadWslMappedDriveStartup.mockReset().mockRejectedValue(STOP)
  })

  // The bridge offline rollout is decided there only for a desktop main that isn't serving; a
  // missing flag reads as a backend or orcad core, which never decides it.
  it.each([false, true])('tells it whether this launch serves (serve: %s)', async (serve) => {
    fixture.state.isServeMode = serve
    await expect(initializeReadyFoundation()).rejects.toBe(STOP)
    expect(fixture.loadWslMappedDriveStartup).toHaveBeenCalledWith('/user-data', serve)
  })
})
