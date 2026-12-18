import type { AndroidApkPart } from '../../../shared/emulator/android-apk-transfer'
import { randomUUID } from 'node:crypto'
import { ScrcpyVideoRegistry } from '../scrcpy-video-registry'
import { listenForPairedAndroidVideo } from './paired-android-video'
import { AvccFrameParser } from '../avcc-frame-parser'

type SharedDevice = {
  id: string
  name: string
  ownerHost?: string
  backend: 'android' | 'ios'
  owner: string
  screenOn: boolean | null
  url?: string
  open(): Promise<string>
  send(input: string): void
  upload(id: string, part: AndroidApkPart, viewer: string): Promise<void>
  acknowledge(request: string, error?: string): void
}

export class SharedAndroidDevices {
  private readonly devices = new Map<string, SharedDevice>()

  list() {
    return [...this.devices.values()].map(({ id, name, ownerHost, backend }) => ({
      id,
      name,
      backend,
      state: 'booted' as const,
      detail: 'shared',
      ownerHost,
      isAvailable: true as const
    }))
  }

  ownsUrl(url: string | undefined) {
    return !!url && [...this.devices.values()].some((d) => d.url === url)
  }

  get(id: string) {
    const device = this.devices.get(id)
    if (!device) {
      throw new Error('This Android device is no longer shared.')
    }
    return device
  }

  publish(
    owner: string,
    name: string,
    send: (input: string) => void,
    ownerHost?: string,
    apkInstall = false,
    backend: 'ios' | 'android' = 'android'
  ) {
    if ([...this.devices.values()].filter((d) => d.owner === owner).length >= 8) {
      throw new Error('Close an existing device share first.')
    }
    const id = `shared-${backend}:${randomUUID()}`
    const frames = new ScrcpyVideoRegistry()
    frames.register(id, () => {})
    let endpoint: ReturnType<typeof listenForPairedAndroidVideo> | undefined
    const parser = new AvccFrameParser((frame) => frames.pushFrame(id, { ...frame, pts: '0' }))
    let current: { viewer: string; id: string; ownerId: string } | undefined
    let pending:
      | { request: string; settle(error?: string): void; interrupted(reason: string): void }
      | undefined
    const entry: SharedDevice = {
      id,
      owner,
      ownerHost,
      backend,
      screenOn: null,
      name,
      send,
      upload(transfer, part, viewer) {
        if (!apkInstall) {
          throw new Error(
            'Update Orca on the device host and share the Android device again to install APKs.'
          )
        }
        if (pending) {
          throw new Error('Another APK request is in progress on this device.')
        }
        const session =
          part.action === 'start' ? { viewer, id: transfer, ownerId: randomUUID() } : current
        if (!session || session.viewer !== viewer || session.id !== transfer) {
          throw new Error('This APK transfer is no longer active. Drop the file again.')
        }
        const request = randomUUID()
        return new Promise<void>((resolve, reject) => {
          const settle = (error?: string) => {
            clearTimeout(timer)
            pending = undefined
            if (error) {
              reject(new Error(error))
            } else {
              current = part.action === 'start' || part.action === 'write' ? session : undefined
              resolve()
            }
          }
          const interrupted = (reason: string) =>
            settle(
              part.action === 'install'
                ? `${reason} APK installation outcome unknown. Check the device.`
                : reason
            )
          const timer = setTimeout(
            () =>
              interrupted(
                'The device host did not acknowledge the APK request. Check its connection.'
              ),
            90_000
          ).unref()
          pending = { request, settle, interrupted }
          try {
            send(JSON.stringify({ apk: { request, device: entry.id, id: session.ownerId, part } }))
          } catch (error) {
            settle(error instanceof Error ? error.message : 'The device host disconnected.')
          }
        })
      },
      acknowledge(request, error) {
        if (pending?.request === request) {
          pending.settle(error)
        }
      },
      open: async () => {
        endpoint ??= listenForPairedAndroidVideo(
          frames,
          id,
          send,
          backend === 'ios' ? undefined : () => entry.screenOn,
          backend
        ).catch((error) => {
          endpoint = undefined
          throw error
        })
        const { url } = await endpoint
        if (!this.devices.has(id)) {
          throw new Error('Device share closed.')
        }
        entry.url = url
        return url
      }
    }
    this.devices.set(id, entry)
    return {
      id,
      push: (bytes: Uint8Array) => parser.push(bytes),
      close: () => {
        pending?.interrupted('The Android device is no longer shared.')
        this.devices.delete(id)
        frames.stop(id)
        void endpoint?.then(
          (server) => server.close(),
          () => {}
        )
      }
    }
  }
}

export const sharedAndroidDevices = new SharedAndroidDevices()
