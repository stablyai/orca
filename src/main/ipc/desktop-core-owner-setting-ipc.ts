// COMPAT(desktop-core-owner): internal startup switch; delete with the main-owned path at flip.
import { ipcMain } from 'electron'
import {
  DESKTOP_CORE_OWNER_GET_STATUS_CHANNEL,
  DESKTOP_CORE_OWNER_SET_ENABLED_CHANNEL
} from '../../shared/backend/desktop-core-owner-contract'
import {
  getDesktopCoreOwnerStatus,
  setDesktopCoreOwnerEnabled
} from '../startup/desktop-core-owner-store'
import { isFullTrustRendererSender } from './renderer-requests/main-renderer-sender-trust'

export function registerDesktopCoreOwnerIpcHandlers(): void {
  ipcMain.handle(DESKTOP_CORE_OWNER_GET_STATUS_CHANNEL, (event) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized desktopCoreOwner:getStatus sender')
    }
    return getDesktopCoreOwnerStatus()
  })

  ipcMain.handle(DESKTOP_CORE_OWNER_SET_ENABLED_CHANNEL, (event, enabled: unknown) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized desktopCoreOwner:setEnabled sender')
    }
    if (typeof enabled !== 'boolean') {
      throw new Error('Invalid desktopCoreOwner:setEnabled payload')
    }
    return setDesktopCoreOwnerEnabled(enabled)
  })
}
