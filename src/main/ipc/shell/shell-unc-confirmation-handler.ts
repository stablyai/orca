import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { translateMain } from '../../i18n/main-i18n'
import { formatUncHostForDisplay, normalizeUncHostKey } from '../../../shared/file-access/unc-host'
import { approveUncHostForSession } from '../../filesystem/access/unc-host-approval'

export type UncHostConfirmDecision = 'allow-once' | 'always-allow' | 'cancel'

export function registerShellUncConfirmationHandler(
  store: RuntimeStore,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'shell:confirmUncHostAccess',
    async (event, rawHost: unknown): Promise<UncHostConfirmDecision> => {
      if (typeof rawHost !== 'string') {
        return 'cancel'
      }
      const hostKey = normalizeUncHostKey(rawHost)
      const displayHost = formatUncHostForDisplay(rawHost)
      if (!hostKey || !displayHost) {
        return 'cancel'
      }
      const parentWindow = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.MessageBoxOptions = {
        type: 'warning',
        message: translateMain(
          'shell.uncConfirm.title',
          'Open file on network share \\\\{{host}}?',
          { host: displayHost }
        ),
        detail: translateMain(
          'shell.uncConfirm.detail',
          'Windows may send your sign-in credentials to {{host}}. Only continue if you trust this server.',
          { host: displayHost }
        ),
        buttons: [
          translateMain('shell.uncConfirm.open', 'Open'),
          translateMain('shell.uncConfirm.alwaysAllow', 'Always allow {{host}}', {
            host: displayHost
          }),
          translateMain('shell.uncConfirm.cancel', 'Cancel')
        ],
        defaultId: 2,
        cancelId: 2
      }
      const result =
        parentWindow && !parentWindow.isDestroyed()
          ? await dialog.showMessageBox(parentWindow, options)
          : await dialog.showMessageBox(options)
      if (result.response === 0) {
        approveUncHostForSession(hostKey)
        return 'allow-once'
      }
      if (result.response === 1) {
        approveUncHostForSession(hostKey)
        const existing = store.getSettings().allowedUncHosts ?? []
        if (!existing.some((entry) => normalizeUncHostKey(entry) === hostKey)) {
          store.updateSettings?.(
            { allowedUncHosts: [...existing, hostKey] },
            { notifyListeners: true }
          )
        }
        return 'always-allow'
      }
      return 'cancel'
    }
  )
}
