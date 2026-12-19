import { receiveAndroidApk } from '../../emulator/android/receive-android-apk'
import { randomUUID } from 'node:crypto'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { app, BrowserWindow, dialog } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  resolveEnvironment,
  resolveEnvironmentPairingOffer
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { shareAndroidVideoSource } from '../../../shared/remote-runtime/requests/share-android-video-source'
import { scrcpyVideoRegistry } from '../../emulator/scrcpy-video-registry'

type DeviceShare = { environment: string | null; stop: AbortController; finished: Promise<void> }

export type ResolveEmulatorShareSource = (
  device: string,
  backend: 'ios' | 'android'
) => Promise<{
  url: string
  wsUrl?: string
  device: string
  typeSimulator?: (text: string) => Promise<void>
}>
export function registerDeviceSharing(
  ipc: IpcHandleRegistrar,
  resolveSource: ResolveEmulatorShareSource
) {
  const shares = new Map<string, DeviceShare>()
  ipc.handle('emulator:deviceShare', async (event, args) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || typeof args?.device !== 'string') {
      throw new Error('A local Android device is required.')
    }
    const { device, action, name, environment } = args
    const active = shares.get(device)
    if (action === 'status') {
      return active?.environment ?? null
    }
    if (action === 'stop') {
      if (active) {
        active.environment = null
        active.stop.abort()
        await active.finished
      }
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
    if (active) {
      throw new Error('A share is already starting or running for this device.')
    }
    const stop = new AbortController()
    const finished = Promise.withResolvers<void>()
    const share: DeviceShare = { environment: null, stop, finished: finished.promise }
    shares.set(device, share)
    const cancel = () => stop.abort()
    const lifetime = abortWhenRendererGone(event.sender)
    lifetime.signal.addEventListener('abort', cancel, { once: true })
    app.once('before-quit', cancel)
    const cleanup = () => {
      if (shares.get(device) === share) {
        shares.delete(device)
      }
      app.off('before-quit', cancel)
      lifetime.dispose()
      finished.resolve()
    }
    try {
      const profile = app.getPath('userData')
      const hub = await resolveEnvironment(profile, environment)
      const offer = await resolveEnvironmentPairingOffer(profile, hub.id)
      stop.signal.throwIfAborted()
      const consent = await dialog.showMessageBox(owner, {
        signal: stop.signal,
        type: 'question',
        message: translateMain('emulator.share.confirm', 'Share this device through {{hub}}?', {
          hub: hub.name
        }),
        detail:
          args.backend === 'ios'
            ? translateMain(
                'emulator.share.simulatorAudience',
                'Desktops paired with this server can view and control this simulator until you stop sharing.'
              )
            : translateMain(
                'emulator.share.audience',
                'Other desktops paired with this server can view the screen, control the device and install APKs until you stop sharing.'
              ),
        buttons: [
          translateMain('emulator.share.cancel', 'Cancel'),
          translateMain('emulator.share.start', 'Share device')
        ],
        defaultId: 0,
        cancelId: 0
      })
      if (consent.response !== 1 || owner.isDestroyed() || event.sender.isDestroyed()) {
        cleanup()
        return null
      }
      stop.signal.throwIfAborted()
      const source =
        args.backend === 'ios' || !scrcpyVideoRegistry.has(device)
          ? await resolveSource(device, args.backend === 'ios' ? 'ios' : 'android')
          : { url: await scrcpyVideoRegistry.pairedUrl(device), device, wsUrl: undefined }
      stop.signal.throwIfAborted()
      const shareId = randomUUID()
      await new Promise<void>((resolve, reject) => {
        void shareAndroidVideoSource(
          pairedRuntimeConnectionFromOffer(offer),
          source.url,
          name.trim(),
          stop.signal,
          () => {
            if (!stop.signal.aborted) {
              share.environment = environment
              resolve()
            }
          },
          (id, part) => receiveAndroidApk(source.device, shareId, id, part),
          source.wsUrl,
          'typeSimulator' in source ? source.typeSimulator : undefined
        )
          .then(() => reject(new Error('The device share ended.')), reject)
          .finally(cleanup)
      })
      return environment
    } catch (error) {
      cleanup()
      throw error
    }
  })
}
