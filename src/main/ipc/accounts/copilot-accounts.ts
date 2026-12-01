import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { CopilotAccountStatus } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { electronDocumentEndpoint } from '../../backend-desktop/electron-document-endpoint'
import { retainCopilotSettingsSurface } from '../../providers/accounts/provider-usage-policy'
import { readCopilotCliAccount } from '../../rate-limits/providers/copilot/copilot-cli-user-cache'

type SurfaceEvent = Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>

type SettingsSurface = {
  release: () => void
  owns: (event: SurfaceEvent) => boolean
}

const settingsSurfaces = new Map<number, SettingsSurface>()
let nextSettingsSurfaceId = 1

/** The surface belongs to the document that opened it. Close from that document still releases,
 *  and so does destruction or replacement when close never arrives. */
function openSettingsSurface(event: SurfaceEvent): number {
  const id = nextSettingsSurfaceId
  nextSettingsSurfaceId += 1
  const document = electronDocumentEndpoint(event)
  const watch = document.watchRetirement()
  const releaseRetain = retainCopilotSettingsSurface()
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    settingsSurfaces.delete(id)
    watch.dispose()
    releaseRetain()
  }
  watch.signal.addEventListener('abort', release, { once: true })
  if (watch.signal.aborted || document.isGone() || !document.isCurrent()) {
    release()
    return id
  }
  settingsSurfaces.set(id, {
    release,
    owns: (closeEvent) => {
      if (!document.isCurrent()) {
        return false
      }
      const closer = electronDocumentEndpoint(closeEvent)
      return closer.hostId === document.hostId && closer.isCurrent()
    }
  })
  return id
}

export function registerCopilotAccountHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('copilotAccounts:openSettingsSurface', (event) => openSettingsSurface(event))
  ipc.handle('copilotAccounts:closeSettingsSurface', (event, id: unknown) => {
    if (typeof id !== 'number') {
      return
    }
    const surface = settingsSurfaces.get(id)
    if (!surface?.owns(event)) {
      return
    }
    surface.release()
  })
  ipc.handle('copilotAccounts:getStatus', async (): Promise<CopilotAccountStatus> => {
    try {
      return await readCopilotCliAccount()
    } catch (error) {
      return {
        signedIn: false,
        login: null,
        planType: null,
        configRead: 'read-error',
        error: error instanceof Error ? error.message : 'Unable to read Copilot sign-in'
      }
    }
  })
}
