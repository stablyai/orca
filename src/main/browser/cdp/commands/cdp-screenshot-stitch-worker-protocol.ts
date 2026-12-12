// Keep worker/client protocol free of Electron, worker_threads, and zod imports.

// Bounds stitched images; 16384 is also Chromium's largest texture edge.
export const MAX_STITCH_EDGE_PX = 16_384
// Caps worker heap and transfer payload; 32 MP is a 128 MB RGBA canvas.
export const MAX_STITCH_PIXELS = 32 * 1024 * 1024

export type ScreenshotStitchSpan = {
  offset: number
  size: number
}

export type ScreenshotStitchPlan = {
  columns: ScreenshotStitchSpan[]
  rows: ScreenshotStitchSpan[]
}

export type ScreenshotStitchOutputFormat = 'png' | 'bgra'

export type ScreenshotStitchWorkerRequest = {
  id: number
  plan: ScreenshotStitchPlan
  tiles: Uint8Array[][]
  outputFormat: ScreenshotStitchOutputFormat
}

export type ScreenshotStitchWorkerResponse =
  | {
      id: number
      ok: true
      format: ScreenshotStitchOutputFormat
      width: number
      height: number
      bytes: Uint8Array
    }
  | {
      id: number
      ok: false
      error: string
    }
