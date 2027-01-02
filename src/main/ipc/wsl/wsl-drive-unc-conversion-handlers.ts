/**
 * IPC for converting UNC Windows-drive projects to their drive paths, and what the last
 * startup did with a journaled conversion. Refused off Windows and while the internal WSL hosts
 * gate is closed, before anything is read.
 */
import { randomUUID } from 'node:crypto'
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { WslDriveUncConversionResult } from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readProfileProjectTransferState } from '../../orca-profiles/project-transfer/profile-project-domain-state'
import { getOrcaProfileListState } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WSL_DRIVE_UNC_CONVERSION_CHANNELS } from './lazy-wsl-drive-project-handlers'
import type { Store } from '../../persistence/loading-store/store'
import { pauseWslMoveScope } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-pause'
import { wslMoveResumeWhen } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-run-end'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startWslDriveUncConversion } from '../../wsl/filesystem/wsl-drive-unc-conversion-run'
import { wslHostsGateOpen, wslHostsOptedIn } from '../../wsl/host-lifecycle/wsl-host-gate'
import { createWslMoveDriverDeps } from './wsl-move-driver-wiring'
import { wslMoveMainPorts } from './wsl-move-main-ports'
import { mainWindowWebContents } from '../../window/app-window-registry'
import {
  listPendingWslDriveUncRendererRewrites,
  recordWslDriveUncRendererStoreRewritten
} from '../../wsl/filesystem/wsl-drive-unc-conversion-renderer'
import {
  listPendingDistroWorktreeWindowStores,
  recordDistroWorktreeWindowStore
} from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-window-stores'
import { WSL_DRIVE_UNC_MAIN_STORE_IDS } from '../../wsl/filesystem/wsl-drive-unc-conversion-stores'
import type { WslDriveUncPendingRendererRewrite } from '../../../shared/wsl-move/wsl-drive-unc-renderer-store-keys'
import type { WslMoveRecordStoreRewrittenResult } from '../../../shared/wsl-move/wsl-move-renderer-rewrite-types'
import { readWslDistroDriveMounts } from '../../wsl/filesystem/wsl-drive-unc-mounts'
import { restartToFinishMove } from './restart-to-finish-move'
import { parseWslDriveUncConversionRequest } from './wsl-drive-unc-conversion-request'
import { noteDriveConversionResult } from './wsl-drive-conversion-refused-hold'

export function registerWslDriveUncConversionHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    for (const channel of WSL_DRIVE_UNC_CONVERSION_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
  ipc.handle(
    'wslDriveUnc:convert',
    async (event: IpcMainInvokeEvent, args: unknown): Promise<WslDriveUncConversionResult> => {
      // Opt-in, so the setting off or a block learned this run stops a conversion before it starts.
      if (!isAvailable() || !wslHostsOptedIn(store.getSettings())) {
        throw new Error('wsl_drive_unc_unavailable')
      }
      const request = parseWslDriveUncConversionRequest(args)
      const userDataPath = app.getPath('userData')
      const { activeProfileId } = getOrcaProfileListState()
      const pauseDeps = createWslMoveDriverDeps(
        store,
        runtime,
        'user',
        'pause-only',
        wslMoveMainPorts()
      )
      let restarting = false
      const result = await startWslDriveUncConversion(
        {
          userDataPath,
          profileId: activeProfileId,
          readDriveMounts: readWslDistroDriveMounts,
          readProfileState: async () => {
            await store.flushPendingOrThrowAsync()
            return readProfileProjectTransferState(activeProfileId, getProfileUserDataPath()).state
          },
          pause: (scope) => pauseWslMoveScope(pauseDeps, scope),
          // Host Git on purpose: Git for Windows must be able to own the converted project.
          runWindowsGit: async (gitArgs, cwd) =>
            (await gitExecFileAsync(gitArgs, { cwd, hostGit: true })).stdout,
          restart: () => {
            restarting = true
            restartToFinishMove(event, 'wsl-drive-conversion')
          },
          newMigrationId: () => randomUUID(),
          now: () => new Date()
        },
        request
      ).finally(async () => {
        if (!restarting) {
          pauseDeps.resumePausedWorkspaces(await wslMoveResumeWhen(request.distro))
        }
      })
      noteDriveConversionResult(request, result, store)
      return result
    }
  )
  // The rest follow the journal, whatever the gate or platform: those paths have already changed.
  ipc.handle('wslDriveUnc:listPendingRendererRewrites', (): WslDriveUncPendingRendererRewrite[] => [
    ...listPendingWslDriveUncRendererRewrites(app.getPath('userData')),
    ...listPendingDistroWorktreeWindowStores(app.getPath('userData'))
  ])
  ipc.handle(
    'wslDriveUnc:recordStoreRewritten',
    (event: IpcMainInvokeEvent, args: unknown): WslMoveRecordStoreRewrittenResult => {
      // The stores live in the main window's storage; another window's copy is not them.
      if (mainWindowWebContents()?.id !== event.sender.id) {
        return { recorded: false, reason: 'not-main-window' }
      }
      const record = typeof args === 'object' && args !== null ? args : {}
      const migrationId = 'migrationId' in record ? record.migrationId : undefined
      const storeId = 'storeId' in record ? record.storeId : undefined
      if (typeof migrationId !== 'string' || typeof storeId !== 'string') {
        return { recorded: false, reason: 'unknown-store' }
      }
      const recorded = recordWslDriveUncRendererStoreRewritten(
        app.getPath('userData'),
        { migrationId, storeId },
        WSL_DRIVE_UNC_MAIN_STORE_IDS
      )
      return !recorded.recorded && recorded.reason === 'not-pending'
        ? recordDistroWorktreeWindowStore(app.getPath('userData'), { migrationId, storeId })
        : recorded
    }
  )
}

function isAvailable(): boolean {
  return process.platform === 'win32' && wslHostsGateOpen()
}
