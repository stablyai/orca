import { requireOptionalNativeModule } from 'expo-modules-core'

type ScreencastFrameModule = {
  storeScreencastFrame?: (
    session: string,
    stream: string,
    seq: number,
    format: 'jpeg' | 'png',
    image: Uint8Array
  ) => string | null
  clearScreencastFrames?: (session: string, stream: string) => void
}

export function nativeScreencastFrames(session: string) {
  const module = requireOptionalNativeModule<ScreencastFrameModule>('OrcaMobileWebShell')
  if (!module?.storeScreencastFrame || !module.clearScreencastFrames) {
    return undefined
  }
  const { storeScreencastFrame, clearScreencastFrames } = module
  return {
    store: (stream: string, seq: number, format: 'jpeg' | 'png', image: Uint8Array) =>
      storeScreencastFrame(session, stream, seq, format, image),
    clear: (stream: string) => {
      try {
        clearScreencastFrames(session, stream)
      } catch {
        // The native document may already have retired its frames.
      }
    }
  }
}
