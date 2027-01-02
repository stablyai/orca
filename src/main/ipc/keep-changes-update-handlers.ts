import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { KeepChangesAction } from '#shared/updater/keep-changes-update'
import { loadSourceBuild } from '../local-builds/source-build'
import { quitForRegisteredRelaunch } from '../startup/quit/app-relaunch'
import { getMacUpdateRunningInstances } from '../updater/mac-install/macos-update-running-instances'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { isFullTrustUIRendererMainFrame } from './ui'

export const KEEP_CHANGES_IPC_CHANNELS = [
  'updater:keepChanges:get',
  'updater:keepChanges:act'
] as const

export function registerKeepChangesUpdateHandlers(): void {
  for (const channel of KEEP_CHANGES_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  ipcMain.handle('updater:keepChanges:get', async (event) => {
    assertTrustedSender(event)
    return (await loadKeepChangesUpdate())?.snapshot() ?? null
  })
  ipcMain.handle('updater:keepChanges:act', async (event, action: KeepChangesAction) => {
    assertTrustedSender(event)
    const updater = await loadKeepChangesUpdate()
    if (!updater) {
      throw new Error('Local build updates are unavailable')
    }
    await updater.act(action)
  })
}

async function loadKeepChangesUpdate() {
  const source = await loadSourceBuild()
  // Packaging and replacing the app are only worked out for Apple silicon.
  if (!source || process.arch !== 'arm64') {
    return null
  }
  const { keepChangesUpdate } = await import('../local-builds/keep-changes/keep-changes-update')
  return keepChangesUpdate({
    source,
    publish: (snapshot) => sendToAllFullWindows('updater:keepChanges:changed', snapshot),
    otherInstances: getMacUpdateRunningInstances,
    quitForSwitch: quitForRegisteredRelaunch
  })
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isFullTrustUIRendererMainFrame(event)) {
    throw new Error('Unauthorized update sender')
  }
}
