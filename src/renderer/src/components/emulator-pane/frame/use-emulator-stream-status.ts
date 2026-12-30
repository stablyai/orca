import { useCallback, useImperativeHandle, useState, type RefObject } from 'react'
import { scrcpyDeviceIdFromStreamUrl } from '@/lib/simulator/runtime/emulator-scrcpy-stream-url'
import type { StreamSize } from './emulator-device-frame-layout'

type EmulatorStreamStatusArgs = {
  previewUrl: string | undefined
  streamKey: string | undefined
  /** Filled only for scrcpy, whose frames already follow the device's turn. */
  uprightStreamSizeRef: RefObject<StreamSize | null>
  onStreamLost?: () => void
}

/** The current stream's frame size and failure; a new stream starts with neither. */
export function useEmulatorStreamStatus({
  previewUrl,
  streamKey,
  uprightStreamSizeRef,
  onStreamLost
}: EmulatorStreamStatusArgs) {
  const [streamError, setStreamError] = useState(false)
  const [streamSize, setStreamSize] = useState<StreamSize | null>(null)
  const [prevStream, setPrevStream] = useState({ previewUrl, streamKey })
  if (prevStream.previewUrl !== previewUrl || prevStream.streamKey !== streamKey) {
    setPrevStream({ previewUrl, streamKey })
    setStreamError(false)
    setStreamSize(null)
  }

  const uprightStreamSize = scrcpyDeviceIdFromStreamUrl(previewUrl) ? streamSize : null
  useImperativeHandle<StreamSize | null, StreamSize | null>(
    uprightStreamSizeRef,
    () => uprightStreamSize,
    [uprightStreamSize]
  )

  const handleStreamSize = useCallback((size: StreamSize) => {
    setStreamError(false)
    setStreamSize((current) =>
      current?.width === size.width && current.height === size.height ? current : size
    )
  }, [])

  const handleStreamError = useCallback(() => {
    setStreamError(true)
    onStreamLost?.()
  }, [onStreamLost])

  return { streamError, streamSize, handleStreamSize, handleStreamError }
}
