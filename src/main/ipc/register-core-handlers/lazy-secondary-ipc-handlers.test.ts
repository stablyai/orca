import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StatsCollector } from '../../stats/collector'
import { registerLazySecondaryIpcHandlers } from './lazy-secondary-ipc-handlers'

const handlers = vi.hoisted(() => new Map<string, (event: IpcMainInvokeEvent) => unknown>())

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test' },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: {
    handle: (channel: string, listener: (event: IpcMainInvokeEvent) => unknown) =>
      handlers.set(channel, listener)
  }
}))

// #62078: `orca serve --supervise` can host the desktop window, so window handlers must own these channels in every mode.
it('answers the Google setup file picker from the window handlers alone', async () => {
  registerLazySecondaryIpcHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration and the picker never read these.
    {} as Store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration and the picker never read these.
    {} as StatsCollector,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration and the picker never read these.
    {} as OrcaRuntimeService
  )
  const pick = handlers.get('googleSetup:pickClientFile')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the picker only passes the sender to the mocked BrowserWindow lookup.
  await expect(pick?.({ sender: {} } as IpcMainInvokeEvent)).resolves.toBeNull()
})
