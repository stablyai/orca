import { app, BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { resolveEnvironmentPairingOffer } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { shareAndroidVideoSource } from '../../../shared/remote-runtime/requests/share-android-video-source'
import { scrcpyVideoRegistry } from '../../emulator/scrcpy-video-registry'

export function registerDeviceSharing(ipc: IpcHandleRegistrar) {
  const shares = new Map<string, { environment: string; stop: AbortController }>()
  ipc.handle('emulator:deviceShare', async (event, args) => {
    if (!BrowserWindow.fromWebContents(event.sender) || typeof args?.device !== 'string') {
      throw new Error('A local Android device is required.')
    }
    const { device, action, name, environment } = args
    const active = shares.get(device)
    if (action === 'status') {
      return active?.environment ?? null
    }
    if (action === 'stop') {
      active?.stop.abort()
      return null
    }
    if (
      action !== 'start' ||
      typeof environment !== 'string' ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 96
    ) {
      throw new Error('Choose a paired server and a device label.')
    }
    const offer = await resolveEnvironmentPairingOffer(app.getPath('userData'), environment)
    const source = await scrcpyVideoRegistry.pairedUrl(device)
    if (shares.has(device)) {
      throw new Error('This device is already being shared.')
    }
    const stop = new AbortController()
    shares.set(device, { environment, stop })
    const cancel = () => stop.abort()
    event.sender.once('destroyed', cancel)
    await new Promise<void>((resolve, reject) => {
      void shareAndroidVideoSource(
        pairedRuntimeConnectionFromOffer(offer),
        source,
        name.trim(),
        stop.signal,
        resolve
      )
        .then(() => reject(new Error('The device share ended.')), reject)
        .finally(() => {
          shares.delete(device)
          event.sender.removeListener('destroyed', cancel)
        })
    })
    return environment
  })
}
