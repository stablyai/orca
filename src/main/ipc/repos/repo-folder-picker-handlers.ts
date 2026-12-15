import type { BrowserWindow, IpcMainInvokeEvent, OpenDialogOptions } from 'electron'
import { ipcMain } from 'electron'
import { dirname } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { withoutWslMovedRepos } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'

// Why: the OS's last-used folder is shared with attachment and save dialogs, so start beside the newest local project.
export function newestLocalProjectParent(repos: Repo[]): string | undefined {
  let newest: Repo | undefined
  for (const repo of withoutWslMovedRepos(repos)) {
    if (
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      (!newest || repo.addedAt > newest.addedAt)
    ) {
      newest = repo
    }
  }
  return newest ? dirname(newest.path) : undefined
}

export function registerRepoFolderPickerHandlers(
  getMainWindow: () => BrowserWindow | null,
  getDefaultPath: (event: IpcMainInvokeEvent) => Promise<string | undefined> | string | undefined,
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain
): void {
  let resolvingPath = false
  const pick = async (event: IpcMainInvokeEvent, multi: boolean) => {
    if (resolvingPath) {
      return []
    }
    resolvingPath = true
    let defaultPath: string | undefined
    try {
      defaultPath = await getDefaultPath(event)
    } finally {
      resolvingPath = false
    }
    if (event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) {
      return []
    }
    const properties: OpenDialogOptions['properties'] = ['openDirectory']
    if (multi) {
      properties.push('multiSelections')
    }
    // macOS creates typed partial paths with createDirectory enabled. Defer creation to submit.
    const result = await showSingleFlightOpenDialog(
      { defaultPath, properties },
      resolveSenderWindow(event.sender) ?? getMainWindow()
    )
    return result.canceled ? [] : result.filePaths
  }
  ipc.handle('repos:pickFolder', async (event) => (await pick(event, false))[0] ?? null)
  ipc.handle('repos:pickFolders', (event) => pick(event, true))
  ipc.handle('repos:pickDirectory', async (event) => (await pick(event, false))[0] ?? null)
}

export function registerBackendRepoPickers(
  getMainWindow: () => BrowserWindow | null,
  core: { listRepos(event: IpcMainInvokeEvent): Promise<unknown> }
): void {
  registerRepoFolderPickerHandlers(getMainWindow, async (event) => {
    try {
      const repos = await core.listRepos(event)
      return Array.isArray(repos) ? newestLocalProjectParent(repos) : undefined
    } catch {
      return undefined
    }
  })
}
