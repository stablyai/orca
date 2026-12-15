import type { BrowserWindow, OpenDialogOptions } from 'electron'
import { ipcMain } from 'electron'
import { stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { withoutWslMovedRepos } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'

// Why: the OS's last-used folder is shared with attachment and save dialogs, so start beside the newest local project.
function newestLocalProjectParent(store: Pick<Store, 'getRepos'>): string | undefined {
  let newest: Repo | undefined
  for (const repo of withoutWslMovedRepos(store.getRepos())) {
    if (
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      (!newest || repo.addedAt > newest.addedAt)
    ) {
      newest = repo
    }
  }
  return newest ? dirname(newest.path) : undefined
}

async function resolvePickerDefaultPath(
  requested: unknown,
  fallback: string | undefined
): Promise<string | undefined> {
  const candidate =
    typeof requested === 'object' &&
    requested !== null &&
    'defaultPath' in requested &&
    typeof (requested as { defaultPath?: unknown }).defaultPath === 'string'
      ? (requested as { defaultPath: string }).defaultPath.trim()
      : ''
  if (!candidate || !isAbsolute(candidate)) {
    return fallback
  }
  for (const dir of [candidate, dirname(candidate)]) {
    const info = await stat(dir).catch(() => null)
    if (info?.isDirectory()) {
      return dir
    }
  }
  return fallback
}

export function registerRepoFolderPickerHandlers(
  mainWindow: BrowserWindow,
  store: Pick<Store, 'getRepos'>,
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain
): void {
  const projectPickerOptions = (
    properties: OpenDialogOptions['properties'],
    defaultPath = newestLocalProjectParent(store)
  ): OpenDialogOptions => ({ defaultPath, properties })

  ipc.handle('repos:pickFolder', async (event, rawArgs?: unknown) => {
    const parentWindow = resolveSenderWindow(event.sender) ?? mainWindow
    const defaultPath = await resolvePickerDefaultPath(rawArgs, newestLocalProjectParent(store))
    const result = await showSingleFlightOpenDialog(
      projectPickerOptions(['openDirectory'], defaultPath),
      parentWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })

  ipc.handle('repos:pickFolders', async (event) => {
    const parentWindow = resolveSenderWindow(event.sender) ?? mainWindow
    const result = await showSingleFlightOpenDialog(
      projectPickerOptions(['openDirectory', 'multiSelections']),
      parentWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return []
    }
    return result.filePaths
  })

  // Clone destinations need a generic picker because they may not contain a Git repo.
  ipc.handle('repos:pickDirectory', async (event) => {
    const parentWindow = resolveSenderWindow(event.sender) ?? mainWindow
    const result = await showSingleFlightOpenDialog(
      // macOS creates typed partial paths when directory creation is enabled; defer creation to submit.
      projectPickerOptions(['openDirectory']),
      parentWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })
}
