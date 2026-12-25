import type { H264PictureSize } from './h264-sps-picture-size'
import type { ScrcpyStreamOptions } from './scrcpy-stream-session'
export type ScrcpyControlTarget = {
  // Touch positions must carry this size; the server drops events sized for another frame.
  videoSize(): H264PictureSize | null
  sendControl(message: Buffer): boolean
  readScreenOn?(): Promise<boolean | null>
  /** True when the server can add a UHID keyboard without changing the device's keyboard configuration. */
  readonly uhidKeyboard?: boolean
}

export async function readAndroidScreenOn({
  runner,
  sdk,
  serial
}: ScrcpyStreamOptions): Promise<boolean | null> {
  const result = await runner(sdk.adb, ['-s', serial, 'shell', 'dumpsys', 'display'], {
    timeoutMs: 2500
  })
  const state =
    result.code === 0 &&
    result.stdout.match(/^\s*mScreenState=(ON|OFF|DOZE(?:_SUSPEND)?)\s*$/m)?.[1]
  return state ? state === 'ON' : null
}
