import { ipcMain } from 'electron'
import { listAnnouncements } from '../../announcements/announcement-feed'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerAnnouncementHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('announcements:list', () => listAnnouncements())
}
