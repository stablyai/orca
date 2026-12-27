import { ipcMain } from 'electron'
import type { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import { rendererCrashBreadcrumbOrigin } from '../../../shared/crash-reporting/crash-breadcrumb-origin'
import { windowOfSender } from '../../window/app-window-registry'
import { recordRendererBreadcrumbFromRenderer } from './crash-reporting-renderer-breadcrumbs'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const CRASH_REPORTING_IPC_CHANNELS = [
  'crashReports:getLatestPending',
  'crashReports:getLatestReport',
  'crashReports:dismiss',
  'crashReports:copyLatestDiagnostics',
  'crashReports:recordRendererError',
  'crashReports:submit'
] as const

export function registerLazyCrashReportingHandlers(store: CrashReportStore): void {
  ipcMain.removeAllListeners('crashReports:recordBreadcrumb')
  ipcMain.on(
    'crashReports:recordBreadcrumb',
    (event, args?: { name?: unknown; data?: unknown }) => {
      const sender = event?.sender
      const origin =
        typeof sender?.id === 'number' ? rendererCrashBreadcrumbOrigin(sender.id) : undefined
      const appWindow = sender ? windowOfSender(sender) : null
      recordRendererBreadcrumbFromRenderer(args, origin, {
        ...(typeof sender?.id === 'number' ? { webContentsId: sender.id } : {}),
        ...(appWindow ? { windowKey: appWindow.windowKey, windowKind: appWindow.kind } : {})
      })
    }
  )

  for (const channel of CRASH_REPORTING_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(CRASH_REPORTING_IPC_CHANNELS, async (ipc) => {
    const { registerCrashReportingHandlers } = await import('./crash-reporting')
    registerCrashReportingHandlers(store, ipc)
  })
}
