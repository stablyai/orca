import { ORCA_UNINSTALL_IPC_CHANNELS } from '#shared/uninstall/orca-uninstall-types'
import { app, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { registerNotebookHandlersOn } from '../notebook-ipc-registration'

export const PET_IPC_CHANNELS = [
  'pet:import',
  'pet:importPetBundle',
  'pet:read',
  'pet:delete'
] as const

export const BITBUCKET_IPC_CHANNELS = [
  'bitbucket:connect',
  'bitbucket:disconnect',
  'bitbucket:status'
] as const

export const EXPORT_IPC_CHANNELS = ['export:html-to-pdf'] as const
export const FEEDBACK_IPC_CHANNELS = ['feedback:submit'] as const
export const ANNOUNCEMENT_IPC_CHANNELS = ['announcements:list'] as const

export function registerLazyRareIpcHandlers(store: Store): void {
  registerLazyIpcHandleGroup(ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaUninstallHandlers } = await import('../orca-uninstall')
    const { uninstallDesktop } = await import('../orca-uninstall-desktop')
    registerOrcaUninstallHandlers(
      store,
      ipc,
      app.getPath('userData'),
      uninstallDesktop,
      (event) => event.senderFrame
    )
  })
  registerLazyIpcHandleGroup(BITBUCKET_IPC_CHANNELS, async (ipc) => {
    const { registerBitbucketHandlers } = await import('../source-control/bitbucket')
    registerBitbucketHandlers(ipc)
  })
  registerLazyFeedbackHandlers()
  registerLazyAnnouncementHandlers()
  registerLazyExportHandlers()
  registerNotebookHandlersOn(store, ipcMain, registerLazyIpcHandleGroup)
  registerLazyPetHandlers()
}

export function registerLazyFeedbackHandlers(): void {
  registerLazyIpcHandleGroup(FEEDBACK_IPC_CHANNELS, async (ipc) => {
    const { registerFeedbackHandlers } = await import('../feedback/feedback')
    registerFeedbackHandlers(ipc)
  })
}

export function registerLazyAnnouncementHandlers(): void {
  registerLazyIpcHandleGroup(ANNOUNCEMENT_IPC_CHANNELS, async (ipc) => {
    const { registerAnnouncementHandlers } = await import('../../announcements/announcement-feed')
    registerAnnouncementHandlers(ipc)
  })
}

export function registerLazyExportHandlers(): void {
  registerLazyIpcHandleGroup(EXPORT_IPC_CHANNELS, async (ipc) => {
    const { registerExportHandlers } = await import('../export')
    registerExportHandlers(ipc)
  })
}

export function registerLazyPetHandlers(): void {
  registerLazyIpcHandleGroup(PET_IPC_CHANNELS, async (ipc) => {
    const { registerPetHandlers } = await import('../pets/pet')
    registerPetHandlers(ipc)
  })
}
