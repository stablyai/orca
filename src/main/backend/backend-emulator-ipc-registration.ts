import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { setAndroidHostClipboard } from '../emulator/android/android-host-clipboard'
import {
  setSimulatorHostClipboard,
  stopSimulatorClipboardWatches
} from '../emulator/simulator-host-clipboard'
import { registerEmulatorHandlerGroup } from '../ipc/emulator/emulator-handler-group'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'

export function registerBackendEmulatorHandlers({
  registrar,
  runtime,
  store,
  callHost
}: {
  registrar: IpcHandleRegistrar
  runtime: OrcaRuntimeService
  store: Store
  callHost(params: BackendRuntimeCoreIpcHostParams, signal?: AbortSignal): Promise<unknown>
}): () => void {
  const isWindow = (sender: Electron.WebContents) => resolveBackendSenderWindow(sender) !== null
  registerEmulatorHandlerGroup(
    registrar,
    { isWindow, isTrustedClipboardSender: (event) => isWindow(event.sender) },
    (id) => runtime.parts.browser.getEmulatorBridge()?.getIosVideoStreamUrl(id),
    (url) => runtime.parts.browser.getEmulatorBridge()?.getIosDeviceForStreamUrl(url),
    true
  )

  const write = async (text: string): Promise<boolean> =>
    (await callHost({ op: 'deviceClipboard', text }).catch(() => false)) === true
  setAndroidHostClipboard({
    enabled: () => store.getSettings().mobileEmulatorAndroidClipboardSync !== false,
    write
  })
  setSimulatorHostClipboard({
    enabled: () => store.getSettings().mobileEmulatorIosClipboardSync === true,
    async write(text, _shouldWrite, afterWrite, { expectedChangeCount, signal }) {
      const count = await callHost(
        { op: 'deviceClipboard', text, expectedChangeCount },
        signal
      ).catch(() => false)
      if (!signal.aborted && (typeof count === 'number' || count === null)) {
        await afterWrite(count)
      }
    }
  })
  const off = store.onSettingsChanged((updates) => {
    if (
      'mobileEmulatorIosClipboardSync' in updates &&
      updates.mobileEmulatorIosClipboardSync !== true
    ) {
      stopSimulatorClipboardWatches()
    }
  })
  return () => {
    off()
    stopSimulatorClipboardWatches()
    setSimulatorHostClipboard(null)
    setAndroidHostClipboard(null)
  }
}
