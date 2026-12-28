import { ipcMain, shell } from 'electron'
import { isKeybindingActionId } from '#shared/keybindings/definitions'
import type { KeybindingActionId, KeybindingFileSnapshot } from '../../shared/keybindings/types'
import type { KeybindingService } from '../keybindings/keybinding-service'
import { broadcastKeybindingsChanged } from '../keybindings/keybindings-broadcast'
import { openPathWithSystemDefault } from '../system-default-open-path'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { isFullTrustRendererSender } from './renderer-requests/main-renderer-sender-trust'

export function registerKeybindingHandlers(
  service: KeybindingService,
  onChanged?: () => void,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Every handler that commits a snapshot publishes it to all windows and plugins, before any
  // shell work that could fail, so no reader keeps an older map or predicate.
  const publish = (snapshot: KeybindingFileSnapshot): KeybindingFileSnapshot => {
    broadcastKeybindingsChanged(snapshot)
    onChanged?.()
    return snapshot
  }

  ipc.handle('keybindings:get', () => service.getSnapshot())

  ipc.handle('keybindings:ensureFile', () => publish(service.ensureFile()))

  ipc.handle(
    'keybindings:setAction',
    (_event, args: { actionId: KeybindingActionId; bindings: string[] | null }) =>
      publish(service.setActionBindings(args.actionId, args.bindings))
  )

  ipc.handle('keybindings:reload', () => publish(service.reload()))

  ipc.handle('keybindings:setUnavailableActionIds', (event, args: { actionIds?: unknown }) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized keybindings:setUnavailableActionIds sender')
    }
    const actionIds = args?.actionIds
    if (
      !Array.isArray(actionIds) ||
      !actionIds.every(
        (id): id is KeybindingActionId => typeof id === 'string' && isKeybindingActionId(id)
      )
    ) {
      throw new Error('Invalid keybindings:setUnavailableActionIds payload')
    }
    const snapshot = service.setWindowUnavailableActionIds(actionIds)
    return snapshot ? publish(snapshot) : null
  })

  ipc.handle('keybindings:openFile', async () => {
    const snapshot = publish(service.ensureFile())
    const error = await openPathWithSystemDefault(snapshot.path)
    if (error) {
      throw new Error(error)
    }
    return snapshot
  })

  ipc.handle('keybindings:revealFile', () => {
    const snapshot = publish(service.ensureFile())
    shell.showItemInFolder(snapshot.path)
    return snapshot
  })
}
