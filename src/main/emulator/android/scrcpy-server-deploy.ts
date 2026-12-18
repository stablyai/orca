import { randomBytes } from 'node:crypto'

// Command options are coupled to SCRCPY_SERVER_VERSION; update protocol handling with the pinned server.

export const SCRCPY_SERVER_VERSION = '2.4'
export const SCRCPY_DEVICE_JAR_PATH = '/data/local/tmp/scrcpy-server.jar'

export function newScid(): string {
  // scrcpy expects a signed 32-bit scid formatted as eight hex digits.
  return (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0')
}

export function pushScrcpyServerArgs(
  serial: string,
  localJarPath: string,
  deviceJarPath: string = SCRCPY_DEVICE_JAR_PATH
): string[] {
  return ['-s', serial, 'push', localJarPath, deviceJarPath]
}

// tunnel_forward makes adb forward local TCP to the server's abstract socket.
export function scrcpyForwardArgs(serial: string, localPort: number, scid: string): string[] {
  return ['-s', serial, 'forward', `tcp:${localPort}`, `localabstract:scrcpy_${scid}`]
}

export function scrcpyRemoveForwardArgs(serial: string, localPort: number): string[] {
  return ['-s', serial, 'forward', '--remove', `tcp:${localPort}`]
}

export type ScrcpyServerOptions = {
  scid: string
  maxSize?: number
  maxFps?: number
  videoBitRate?: number
  /** The server reports each device copy; Android 12+ then shows its clipboard-access toast. */
  clipboardAutosync?: boolean
  deviceJarPath?: string
  version?: string
}

export function startScrcpyServerArgs(serial: string, options: ScrcpyServerOptions): string[] {
  const version = options.version ?? SCRCPY_SERVER_VERSION
  const jar = options.deviceJarPath ?? SCRCPY_DEVICE_JAR_PATH
  const params = [
    `scid=${options.scid}`,
    'log_level=info',
    'tunnel_forward=true',
    'audio=false',
    'control=true',
    'cleanup=true',
    `clipboard_autosync=${options.clipboardAutosync === true}`,
    'video_codec=h264',
    // Late viewers need an independently decodable picture soon after joining.
    'video_codec_options=i-frame-interval=1'
  ]
  if (options.maxSize !== undefined) {
    params.push(`max_size=${options.maxSize}`)
  }
  if (options.maxFps !== undefined) {
    params.push(`max_fps=${options.maxFps}`)
  }
  if (options.videoBitRate !== undefined) {
    params.push(`video_bit_rate=${options.videoBitRate}`)
  }
  return [
    '-s',
    serial,
    'shell',
    `CLASSPATH=${jar}`,
    'app_process',
    '/',
    'com.genymobile.scrcpy.Server',
    version,
    ...params
  ]
}
