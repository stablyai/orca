import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const {
  powerMonitorOn,
  refreshLinearLogins,
  refreshSharedBots,
  stopSharedBots,
  fenceConnector,
  fenceRelay,
  stateStub
} = vi.hoisted(() => {
  const fenceConnector = vi.fn()
  const fenceRelay = vi.fn()
  return {
    powerMonitorOn: vi.fn(),
    refreshLinearLogins: vi.fn(),
    refreshSharedBots: vi.fn(),
    stopSharedBots: vi.fn(),
    fenceConnector,
    fenceRelay,
    stateStub: {
      core: {
        runtime: {
          getConnectorCloud: vi.fn(() => ({ fence: fenceConnector, invites: { up: false } })),
          deleteFolderWorkspace: vi.fn(),
          notifySharedBotsChanged: vi.fn(),
          getCommitMessageAgentEnvironmentResolvers: vi.fn()
        },
        relayHost: { fence: fenceRelay }
      },
      store: {
        getFolderWorkspaces: vi.fn(() => [])
      },
      isQuitting: false,
      initialProxyApplicationReady: Promise.resolve()
    }
  }
})

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  ipcMain: { removeHandler: vi.fn(), handle: vi.fn() },
  powerMonitor: { on: powerMonitorOn }
}))

vi.mock('../../connector-cloud/connector-host-install', () => ({
  installConnectorHost: vi.fn(() => ({ refreshLinearLogins }))
}))

vi.mock('../../ipc/shared-bot-hosts', () => ({
  registerSharedBotHostsHandlers: vi.fn(() => ({
    refresh: refreshSharedBots,
    stop: stopSharedBots
  }))
}))

vi.mock('../../ipc/lazy-ipc-handle-group', () => ({
  registerLazyIpcHandleGroup: vi.fn()
}))

vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    setStandingDownloadClaim: vi.fn(),
    getWorktreeIdForTab: vi.fn()
  }
}))

vi.mock('../../google/google-setup-host-watch', () => ({
  installGoogleSetupHostWatch: vi.fn()
}))

vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: vi.fn(() => join(tmpdir(), 'orca-test-profile'))
}))

vi.mock('../main-process-state', () => ({
  mainProcessState: stateStub
}))

import { publishSystemResume } from '../../power/system-power-lifecycle'
import {
  fenceMainProcessCloudOnQuit,
  installMainProcessConnectorCloud
} from './main-process-connector-startup'

describe('main-process-connector-startup resume lifecycle', () => {
  it('keeps refreshing Linear logins on wake after a cancelled before-quit fence without adding powerMonitor listeners', () => {
    installMainProcessConnectorCloud(false)
    expect(powerMonitorOn).not.toHaveBeenCalled()

    publishSystemResume()
    expect(refreshLinearLogins).toHaveBeenCalledTimes(1)
    expect(refreshSharedBots).toHaveBeenCalledTimes(1)

    // Before-quit fences cloud work, then a renderer can veto/cancel the quit.
    stateStub.isQuitting = true
    fenceMainProcessCloudOnQuit()
    expect(fenceRelay).toHaveBeenCalledTimes(1)
    expect(fenceConnector).toHaveBeenCalledTimes(1)
    expect(stopSharedBots).toHaveBeenCalledTimes(1)
    stateStub.isQuitting = false

    publishSystemResume()
    expect(refreshLinearLogins).toHaveBeenCalledTimes(2)
    expect(refreshSharedBots).toHaveBeenCalledTimes(2)
  })
})
