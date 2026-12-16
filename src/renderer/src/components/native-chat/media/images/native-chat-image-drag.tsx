import { useRef, useState } from 'react'
import { copyableNativeChatImageSrc } from './native-chat-image-copy'

function isLoaded(image: HTMLImageElement): boolean {
  return image.complete && image.naturalWidth > 0 && image.currentSrc === image.src
}

/** Let Chromium drag the original bytes without painting a full-resolution image in every tile. */
function OriginalDragSource({
  src,
  thumbnail
}: {
  src: string
  thumbnail: React.RefObject<HTMLImageElement | null>
}): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  return (
    <img
      alt=""
      aria-hidden
      className="absolute inset-0 size-full opacity-0"
      src={hovered ? src : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerDown={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onDragStart={(event) => {
        const image = event.currentTarget
        const preview = thumbnail.current
        if (!preview || !isLoaded(image)) {
          event.preventDefault()
          return
        }
        event.dataTransfer.setDragImage(
          preview,
          preview.naturalWidth / 2,
          preview.naturalHeight / 2
        )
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
  if (loaded && loaded !== displayed) {
    setLoaded(undefined)
  }
  // The old pixels can remain on screen until the replacement thumbnail actually loads.
  const ready = loaded && loaded === displayed ? original : undefined
  return {
    copySrc: copyableNativeChatImageSrc(ready),
    imageProps: {
      ref,
      draggable: Boolean(ready && ready === displayed),
      onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => {
        if (isLoaded(event.currentTarget)) {
          setLoaded(displayed)
        }
      }
    },
    dragSource:
      ready && ready !== displayed ? <OriginalDragSource src={ready} thumbnail={ref} /> : null
  }
}
