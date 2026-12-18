import { randomUUID } from 'node:crypto'
import { ScrcpyVideoRegistry } from '../scrcpy-video-registry'
import { listenForPairedAndroidVideo } from './paired-android-video'
import { AvccFrameParser } from '../avcc-frame-parser'

type SharedDevice = {
  id: string
  name: string
  ownerHost?: string
  owner: string
  url?: string
  open(): Promise<string>
  send(input: string): void
}

export class SharedAndroidDevices {
  private readonly devices = new Map<string, SharedDevice>()

  list() {
    return [...this.devices.values()].map(({ id, name, ownerHost }) => ({
      id,
      name,
      backend: 'android' as const,
      state: 'booted' as const,
      detail: 'shared',
      ownerHost,
      isAvailable: true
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

  publish(owner: string, name: string, send: (input: string) => void, ownerHost?: string) {
    if ([...this.devices.values()].filter((d) => d.owner === owner).length >= 8) {
      throw new Error('Close an existing device share first.')
    }
    const id = `shared-android:${randomUUID()}`
    const frames = new ScrcpyVideoRegistry()
    frames.register(id, () => {})
    let endpoint: ReturnType<typeof listenForPairedAndroidVideo> | undefined
    const parser = new AvccFrameParser((frame) => frames.pushFrame(id, { ...frame, pts: '0' }))
    const entry: SharedDevice = {
      id,
      owner,
      ownerHost,
      name,
      send,
      open: async () => {
        endpoint ??= listenForPairedAndroidVideo(frames, id, send).catch((error) => {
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
