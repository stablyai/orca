import { useCallback, useState } from 'react'
import type { EmulatorDeviceVisualOrientation, StreamSize } from './emulator-device-frame-layout'

type EmulatorStreamStatusArgs = {
  previewUrl: string | undefined
  streamKey: string | undefined
  onStreamLost?: () => void
  /** The shape of a stream whose frames are always upright. */
  onDisplayOrientation?: (orientation: EmulatorDeviceVisualOrientation) => void
}

/** The current stream's frame size and failure; a new stream starts with neither. */
export function useEmulatorStreamStatus({
  previewUrl,
  streamKey,
  onStreamLost,
  onDisplayOrientation
}: EmulatorStreamStatusArgs) {
  const [streamError, setStreamError] = useState(false)
  const [streamSize, setStreamSize] = useState<StreamSize | null>(null)
  const [prevStream, setPrevStream] = useState({ previewUrl, streamKey })
  if (prevStream.previewUrl !== previewUrl || prevStream.streamKey !== streamKey) {
    setPrevStream({ previewUrl, streamKey })
    setStreamError(false)
    setStreamSize(null)
  }

  const handleStreamSize = useCallback(
    (size: StreamSize) => {
      setStreamError(false)
      setStreamSize((current) =>
        current?.width === size.width && current.height === size.height ? current : size
      )
      // A square display has no shape to read.
      if (size.width !== size.height) {
        onDisplayOrientation?.(size.width > size.height ? 'landscape' : 'portrait')
      }
    },
    [onDisplayOrientation]
  )

  const handleStreamError = useCallback(() => {
    setStreamError(true)
    onStreamLost?.()
  }, [onStreamLost])

  return { streamError, streamSize, handleStreamSize, handleStreamError }
}
