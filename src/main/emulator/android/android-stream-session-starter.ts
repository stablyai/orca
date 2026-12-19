import type { EmulatorSessionInfo } from '../emulator-types'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { lockAndroidStream } from './android-stream-lock'
import { installAndroidApk } from './android-capability-operations'
import { androidApkTransfers } from './android-apk-transfers'
import { androidHostClipboard } from './android-host-clipboard'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { ScrcpyStreamSession } from './scrcpy-stream-session'

export type AndroidStreamHandle = { close: () => void | Promise<void> }

export type StartAndroidStreamParams = {
  runner: AndroidCommandRunner
  sdk: AndroidSdkPaths
  serial: string
  jarPath: string
  maxSize?: number
}

export type StartAndroidStream = (
  params: StartAndroidStreamParams
) => Promise<{ info: EmulatorSessionInfo; handle: AndroidStreamHandle }>

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.byteLength)
  new Uint8Array(arrayBuffer).set(buffer)
  return arrayBuffer
}

export const startAndroidStreamSession: StartAndroidStream = async ({
  runner,
  sdk,
  serial,
  jarPath,
  maxSize
}) => {
  let session: ScrcpyStreamSession | null = null
  const hostClipboard = androidHostClipboard()
  let released: Promise<void> | undefined
  const hasEnded = () => released !== undefined
  const lease = await lockAndroidStream(serial, () =>
    scrcpyVideoRegistry.stop(serial, 'Another Orca instance took ownership of this Android stream.')
  )
  // Register before startup so early config/keyframes enter the replay cache.
  scrcpyVideoRegistry.register(
    serial,
    () => {
      released = lease.release()
      void released.catch((error) => {
        console.warn('Failed to release Android stream lease', error)
      })
      void androidApkTransfers.cancel(serial).catch(() => {})
      session?.close()
    },
    (path) => installAndroidApk(runner, sdk, serial, path, { reinstall: true })
  )
  try {
    const scid = await lease.prepareForward(runner, sdk.adb)
    if (hasEnded()) {
      throw new Error('The Android stream ended before startup. Reconnect to the device.')
    }
    session = await ScrcpyStreamSession.start(
      {
        scid,
        assertOwned: async () => {
          await lease.release.assertOwned()
          if (hasEnded()) {
            throw new Error('The Android stream ended during startup. Reconnect to the device.')
          }
        },
        runner,
        sdk,
        serial,
        localJarPath: jarPath,
        maxSize,
        clipboardAutosync: hostClipboard?.enabled() === true
      },
      {
        onMeta: (meta) => scrcpyVideoRegistry.pushMeta(serial, meta),
        onFrame: (frame) =>
          scrcpyVideoRegistry.pushFrame(serial, {
            config: frame.config,
            keyFrame: frame.keyFrame,
            pts: frame.pts.toString(),
            bytes: toArrayBuffer(frame.data)
          }),
        onError: (message) => {
          if (!hasEnded()) {
            scrcpyVideoRegistry.stop(serial, message)
          }
        },
        onClose: () => {
          if (!hasEnded()) {
            scrcpyVideoRegistry.stop(serial)
          }
        },
        onClipboard: (text) => {
          // A remote viewer or relay alone must never replace the device owner's clipboard.
          if (!hostClipboard?.enabled() || !scrcpyVideoRegistry.isWatchedLocally(serial)) {
            return false
          }
          return hostClipboard.write(text)
        }
      }
    )
  } catch (error) {
    if (!hasEnded()) {
      scrcpyVideoRegistry.stop(serial)
    }
    await released?.catch(() => {})
    throw error
  }
  if (hasEnded()) {
    session.close()
    await released
    throw new Error('The Android stream ended during startup. Reconnect to the device.')
  }
  scrcpyVideoRegistry.attachControl(serial, session)

  return {
    info: androidStreamSessionInfo(serial),
    handle: {
      close: async () => {
        session?.close()
        await released
      }
    }
  }
}

export function androidStreamSessionInfo(serial: string): EmulatorSessionInfo {
  return {
    deviceUdid: serial,
    streamUrl: `scrcpy://${serial}`,
    wsUrl: '',
    streamCodec: 'h264',
    backend: 'android'
  }
}
