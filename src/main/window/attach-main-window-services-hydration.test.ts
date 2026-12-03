// N3 regression test: boot-time local PTY hydration in attachMainWindowServices must build
// WorkspaceIdentity through runtime.resolveWorkspaceIdentity, not raw workspaceIdentityOf.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const captured: {
  onHydratedPty: ((ptyId: string, worktreeId: string) => void) | null
} = vi.hoisted(() => ({
  onHydratedPty: null
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  },
  nativeTheme: {
    shouldUseDarkColors: false
  }
}))

vi.mock('../memory/hydrate-local-pty-registry', () => ({
  hydrateLocalPtyRegistryAtBoot: vi.fn(
    async (_store: unknown, onHydratedPty?: (ptyId: string, worktreeId: string) => void) => {
      captured.onHydratedPty = onHydratedPty ?? null
    }
  )
}))

vi.mock('./app-reload-ipc', () => ({ registerAppReloadHandler: vi.fn() }))
vi.mock('../ipc/repos', () => ({ registerRepoHandlers: vi.fn() }))
vi.mock('../ipc/repos/repos-changed-notification', () => ({ setRepoRemoteClientNotifier: vi.fn() }))
vi.mock('../ipc/worktrees/listing/watched-worktree-catalog-notification', () => ({
  setWorktreeCatalogRemoteClientNotifier: vi.fn()
}))
vi.mock('../ipc/worktrees', () => ({ registerWorktreeHandlers: vi.fn() }))
vi.mock('../ipc/workspace-cleanup/workspace-cleanup', () => ({
  registerWorkspaceCleanupHandlers: vi.fn()
}))
vi.mock('../ipc/pty/register-handlers', () => ({
  attachMainPtyWindow: vi.fn(),
  detachMainPtyWindow: vi.fn(),
  installPtyIpc: vi.fn()
}))
vi.mock('../ipc/pty/ipc/lazy-pty-management-ipc', () => ({
  registerLazyDaemonManagementHandlers: vi.fn()
}))
vi.mock('../ipc/ssh/ssh', () => ({ registerSshHandlers: vi.fn(async () => {}) }))
vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    windowPageRows: { clearTabMutes: vi.fn() },
    unregisterGuestsForRenderer: vi.fn(),
    unregisterAll: vi.fn()
  }
}))
vi.mock('../browser/site-settings/permissions/browser-media-access', () => ({
  hasSystemMediaAccess: vi.fn(() => false),
  requestSystemMediaAccess: vi.fn(async () => false)
}))
vi.mock('../updater/lifecycle/update-agent-activity', () => ({
  hasWorkingUpdateAgents: vi.fn(() => false)
}))
vi.mock('../daemon/providers/lifecycle/daemon-provider-state', () => ({
  listLiveDaemonPtyIds: vi.fn(async () => [])
}))
vi.mock('../ipc/worktrees/creation/worktree-base-directory-watcher', () => ({
  scheduleWorktreeBaseDirectoryWatcherSync: vi.fn(),
  setWorktreeBaseDirectoryWatcherSyncContext: vi.fn()
}))
vi.mock('../ipc/worktrees/listing/lazy-folder-repo-git-upgrade', () => ({
  startLazyFolderRepoGitUpgradeWatch: vi.fn()
}))
vi.mock('../updater/lifecycle/main-window-updater', () => ({
  scheduleMainWindowAutoUpdaterSetup: vi.fn()
}))
vi.mock('./runtime-window-lifecycle', () => ({ registerRuntimeWindowLifecycle: vi.fn() }))
vi.mock('./file-drop/dropped-path-preparation-ipc', () => ({
  registerDroppedPathPreparation: vi.fn()
}))
vi.mock('./security/host-frame-permission-policy', () => ({
  isPluginFramePermissionRequest: vi.fn(() => false)
}))
vi.mock('../plugins/panels/desktop-actions/plugin-frame-desktop-services', () => ({
  installPluginDesktopFrameServices: vi.fn()
}))
vi.mock('./app-window-registry', () => ({
  hasFullTrustWindow: vi.fn(() => false),
  isFullTrustWindowSender: vi.fn(() => true)
}))
vi.mock('../pty/history/terminal-history-gc', () => ({ scheduleHistoryGc: vi.fn() }))
vi.mock('../pty/history/history-gc-worktree-ids', () => ({
  getKnownWorktreeIdsForHistoryGc: vi.fn(() => ({}))
}))
vi.mock('../opencode/status-hooks/hook-service', () => ({
  openCodeHookService: { configDirGc: { schedule: vi.fn() } },
  openCode2HookService: { configDirGc: { schedule: vi.fn() } }
}))

import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { WindowOwnershipService } from '../runtime/window-ownership/window-ownership'
import { workspaceIdentityFor } from '../runtime/window-ownership/workspace-identity-resolution'
import { attachMainWindowServices } from './attach-main-window-services'

function asDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for attachMainWindowServices wiring test.
  return value as T
}

describe('REVIEW-55791 N3: attachMainWindowServices hydration PTY binding', () => {
  beforeEach(() => {
    captured.onHydratedPty = null
  })

  it('N3. routes hydrated local PTY bindings through runtime.resolveWorkspaceIdentity', async () => {
    const ownership = new WindowOwnershipService()
    const nonLocalHostId = toSshExecutionHostId('conn-1')
    const resolveWorkspaceIdentity = vi.fn(
      (worktreeId: string, hostId?: ExecutionHostId | null) => {
        if (worktreeId.startsWith('repo-remote::')) {
          return workspaceIdentityOf(nonLocalHostId, worktreeId)
        }
        return workspaceIdentityFor(worktreeId, hostId)
      }
    )

    const wc = Object.assign(new EventEmitter(), {
      id: 101,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      session: {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn()
      }
    })
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      webContents: wc
    })

    await attachMainWindowServices(
      asDouble<BrowserWindow>(win),
      asDouble<Store>({ getSettings: () => ({}) }),
      asDouble<NativeSettingsProjection>({}),
      asDouble<OrcaRuntimeService>({
        windowOwnership: ownership,
        resolveWorkspaceIdentity,
        getExistingOrchestrationDb: () => null,
        ensureStructuredAgentSessionHost: async () => null
      }),
      undefined,
      undefined,
      { deferSshInitialization: true }
    )

    await vi.waitFor(() => {
      expect(captured.onHydratedPty).not.toBeNull()
    })

    captured.onHydratedPty?.('pty-remote', 'repo-remote::/home/dev/ws1')
    captured.onHydratedPty?.('pty-qualified', `${LOCAL_EXECUTION_HOST_ID}|repo-a::/ws2`)

    expect(resolveWorkspaceIdentity).toHaveBeenCalledWith(
      'repo-remote::/home/dev/ws1',
      LOCAL_EXECUTION_HOST_ID
    )
    expect(resolveWorkspaceIdentity).toHaveBeenCalledWith(
      `${LOCAL_EXECUTION_HOST_ID}|repo-a::/ws2`,
      LOCAL_EXECUTION_HOST_ID
    )
    expect(ownership.workspaceOfPty('pty-remote')).toBe(
      workspaceIdentityOf(nonLocalHostId, 'repo-remote::/home/dev/ws1')
    )
    expect(ownership.workspaceOfPty('pty-qualified')).toBe(
      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/ws2')
    )
  })
})
