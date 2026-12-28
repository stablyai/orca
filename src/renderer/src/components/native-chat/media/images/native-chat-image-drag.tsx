import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import { copyableNativeChatImageSrc } from './native-chat-image-copy'

function isLoaded(image: HTMLImageElement): boolean {
  return image.complete && image.naturalWidth > 0 && image.currentSrc === image.src
}

type DragSource = { prewarm: () => void; release: () => void }

/** Let Chromium drag the original bytes without painting a full-resolution image in every tile. */
function OriginalDragSource({
  original,
  ready,
  control,
  thumbnail
}: {
  original: string | undefined
  ready: string | undefined
  control: React.RefObject<DragSource | null>
  thumbnail: React.RefObject<HTMLImageElement | null>
}): React.JSX.Element | null {
  const image = useRef<HTMLImageElement>(null)
  const unpin = useRef<(() => void) | undefined>(undefined)
  const [dragging, setDragging] = useState<string>()
  const reset = useCallback(() => {
    image.current?.removeAttribute('src')
    unpin.current?.()
    unpin.current = undefined
  }, [])
  const src = dragging ?? original
  useLayoutEffect(() => reset, [reset, src])
  useImperativeHandle(
    control,
    () => ({
      prewarm() {
        const element = image.current
        if (!element || !src || element.getAttribute('src') === src) {
          return
        }
        reset()
        if (src.startsWith('blob:')) {
          unpin.current = holdLocalImageUrl(src, 'tile')
        }
        // Start loading synchronously, before React batches the next pointer event.
        element.src = src
      },
      release() {
        // Chromium cancels the pointer stream when the native drag takes over.
        if (!dragging) {
          reset()
        }
      }
    }),
    [dragging, reset, src]
  )
  if (!src) {
    return null
  }
  // The original can finish loading between pressing a composer thumbnail and starting the drag.
  const syncDraggable = (target: HTMLImageElement): void => {
    target.draggable = !target.parentElement?.draggable || (src === ready && isLoaded(target))
  }
  return (
    <img
      alt=""
      aria-hidden
      className="absolute inset-0 size-full opacity-0"
      ref={image}
      fetchPriority="high"
      onLoad={(event) => syncDraggable(event.currentTarget)}
      onPointerDown={(event) => {
        if (event.button === 0) {
          const target = event.currentTarget
          syncDraggable(target)
          target.setPointerCapture(event.pointerId)
        }
      }}
      onDragStart={(event) => {
        const preview = thumbnail.current
        if (src !== ready || !preview || !isLoaded(event.currentTarget) || event.defaultPrevented) {
          event.preventDefault()
          return
        }
        event.dataTransfer.setDragImage(
          preview,
          preview.naturalWidth / 2,
          preview.naturalHeight / 2
        )
        setDragging(src)
      }}
      onDragEnd={() => {
        reset()
        setDragging(undefined)
      }}
    />
  )
}

export function useNativeChatImageExport(
  displayed: string | undefined,
  original: string | undefined
) {
  const ref = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState<string>()
  const control = useRef<DragSource>(null)
  if (loaded && loaded !== displayed) {
    setLoaded(undefined)
  }
  const prewarm = (): void => control.current?.prewarm()
  const release = (): void => control.current?.release()
  // The old pixels can remain on screen until the replacement thumbnail actually loads.
  const ready = loaded && loaded === displayed ? original : undefined
  return {
    buttonProps: {
      'data-native-chat-copy-image-src': copyableNativeChatImageSrc(ready),
      onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
        if (!event.buttons) {
          prewarm()
        }
      },
      onPointerDown: prewarm,
      onFocus: prewarm,
      onBlur: release,
      onPointerLeave: release,
      onPointerUp: release,
      onPointerCancel: release
    },
    imageProps: {
      ref,
      draggable: Boolean(ready && ready === displayed),
      onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => {
        if (isLoaded(event.currentTarget)) {
          setLoaded(displayed)
        }
      }
    },
    dragSource: (
      <OriginalDragSource
        original={displayed && displayed !== original ? original : undefined}
        ready={ready}
        control={control}
        thumbnail={ref}
      />
    )
  }
}
