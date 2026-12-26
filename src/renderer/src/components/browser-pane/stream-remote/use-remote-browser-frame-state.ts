import { useCallback, useRef, useState } from 'react'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser/screencast/browser-screencast-protocol'

export type RemoteBrowserFrameLayoutMetadata = Pick<
  BrowserScreencastFrameMetadata,
  'deviceWidth' | 'deviceHeight'
>

export type RemoteBrowserFrameUpdate = {
  url: string | null
  cleanMark: number | undefined
}

export type RemoteBrowserFrameState = {
  hasFrame: boolean
  frameLayoutMetadata: RemoteBrowserFrameLayoutMetadata | null
  streamFrameUrlRef: React.MutableRefObject<string | null>
  frameMetadataRef: React.MutableRefObject<BrowserScreencastFrameMetadata | null>
  pendingFrameDecodeRef: React.MutableRefObject<number>
  subscribeFrames: (listener: (frame: RemoteBrowserFrameUpdate) => void) => () => void
  commitDecodedFrame: (url: string, metadata: BrowserScreencastFrameMetadata) => void
  clearFrame: () => void
}

/** Owns the streamed frame's blob URL and metadata outside React state so 60 fps painting causes zero re-renders. */
export function useRemoteBrowserFrameState(): RemoteBrowserFrameState {
  const [hasFrame, setHasFrame] = useState(false)
  const [frameLayoutMetadata, setFrameLayoutMetadata] =
    useState<RemoteBrowserFrameLayoutMetadata | null>(null)
  const setHasFrameRef = useRef(setHasFrame)
  const setFrameLayoutMetadataRef = useRef(setFrameLayoutMetadata)
  const hasFrameRef = useRef(false)
  const streamFrameUrlRef = useRef<string | null>(null)
  const frameMetadataRef = useRef<BrowserScreencastFrameMetadata | null>(null)
  const pendingFrameDecodeRef = useRef(0)
  const frameObserversRef = useRef(new Set<(frame: RemoteBrowserFrameUpdate) => void>())

  const notify = useCallback((frame: RemoteBrowserFrameUpdate): void => {
    for (const listener of Array.from(frameObserversRef.current)) {
      listener(frame)
    }
  }, [])

  const subscribeFrames = useCallback(
    (listener: (frame: RemoteBrowserFrameUpdate) => void): (() => void) => {
      frameObserversRef.current.add(listener)
      if (streamFrameUrlRef.current !== null) {
        listener({
          url: streamFrameUrlRef.current,
          cleanMark: frameMetadataRef.current?.cleanMark
        })
      }
      return () => {
        frameObserversRef.current.delete(listener)
      }
    },
    []
  )

  const commitDecodedFrame = useCallback(
    (nextUrl: string, metadata: BrowserScreencastFrameMetadata): void => {
      const prevUrl = streamFrameUrlRef.current
      streamFrameUrlRef.current = nextUrl
      frameMetadataRef.current = metadata
      setFrameLayoutMetadataRef.current((prev) =>
        prev?.deviceWidth === metadata.deviceWidth && prev?.deviceHeight === metadata.deviceHeight
          ? prev
          : { deviceWidth: metadata.deviceWidth, deviceHeight: metadata.deviceHeight }
      )
      if (!hasFrameRef.current) {
        hasFrameRef.current = true
        setHasFrameRef.current(true)
      }
      notify({ url: nextUrl, cleanMark: metadata.cleanMark })
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl)
      }
    },
    [notify]
  )

  const clearFrame = useCallback((): void => {
    pendingFrameDecodeRef.current += 1
    const prevUrl = streamFrameUrlRef.current
    streamFrameUrlRef.current = null
    frameMetadataRef.current = null
    if (hasFrameRef.current) {
      hasFrameRef.current = false
      setHasFrameRef.current(false)
    }
    setFrameLayoutMetadataRef.current((prev) => (prev === null ? prev : null))
    notify({ url: null, cleanMark: undefined })
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl)
    }
  }, [notify])

  return {
    hasFrame,
    frameLayoutMetadata,
    streamFrameUrlRef,
    frameMetadataRef,
    pendingFrameDecodeRef,
    subscribeFrames,
    commitDecodedFrame,
    clearFrame
  }
}
