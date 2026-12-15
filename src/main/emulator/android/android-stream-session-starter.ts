import type { EmulatorSessionInfo } from '../emulator-types'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { androidHostClipboard } from './android-host-clipboard'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { ScrcpyStreamSession } from './scrcpy-stream-session'

export type AndroidStreamHandle = { close: () => void }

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
  // Register before startup so early config/keyframes enter the replay cache.
  scrcpyVideoRegistry.register(serial, () => session?.close())
  try {
    session = await ScrcpyStreamSession.start(
      {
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
        onError: () => scrcpyVideoRegistry.stop(serial),
        onClose: () => scrcpyVideoRegistry.stop(serial),
        onClipboard: (text) => {
          // An agent driving a device nobody has open must not replace the person's clipboard.
          if (!hostClipboard?.enabled() || !scrcpyVideoRegistry.isWatched(serial)) {
            return false
          }
          hostClipboard.write(text)
          return true
        }
      }
    )
  } catch (error) {
    scrcpyVideoRegistry.stop(serial)
    throw error
  }
  scrcpyVideoRegistry.attachControl(serial, session)

  let closed = false
  return {
    info: androidStreamSessionInfo(serial),
    handle: {
      close: () => {
        if (closed) {
          return
        }
        closed = true
        session?.close()
        scrcpyVideoRegistry.stop(serial)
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
