export const BRIDGE_SCREENCAST_FRAME_URL_GRANT = 'screencastFrameUrl'

export const SCREENCAST_FRAME_URL_PREFIX = '/screencast-frame/'
export const SCREENCAST_FRAME_URL_PATTERN =
  /^\/screencast-frame\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type NativeScreencastFrames = {
  store: (stream: string, seq: number, format: 'jpeg' | 'png', image: Uint8Array) => string | null
  clear: (stream: string) => void
}
