import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  readCustomBrowsers,
  saveCustomBrowsers
} from '../../browser/custom-browsers/custom-browser-settings'
import { openCustomBrowser } from '../../browser/custom-browsers/custom-browser-launch'

export function registerCustomBrowserHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('shell:listCustomBrowsers', () => readCustomBrowsers())
  ipc.handle('shell:saveCustomBrowsers', (_event, value: unknown) => saveCustomBrowsers(value))
  ipc.handle('shell:openCustomBrowser', async (_event, id: unknown, url: unknown) =>
    openCustomBrowser(await readCustomBrowsers(), id, url)
  )
}
