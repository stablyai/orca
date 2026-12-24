import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import type { NativeChatMediaViewerProps } from '../notes/native-chat-media-viewer-props'
import type { NativeChatMediaLoaded } from '../notes/native-chat-notes-handoff'
import { useNativeChatFollowedImage } from './native-chat-captured-image'
import type { ImageRef } from './transcript-image-source'
import {
  generateThumbnailWithSlot,
  needsNativeChatImageInspection
} from './native-chat-image-thumbnail-queue'

/** Chromium decodes an image painted before all its bytes arrive inside the commit, freezing scroll. */
function preloadImage(src: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = image.onerror = () => resolve()
    image.src = src
    // Holding the loaded image here lets the visible one reuse it.
    signal.addEventListener('abort', () => {
      image.src = ''
    })
  })
}

/** A file reread can replace the blob URL after its tile joined the viewer. `preload` holds the
 *  image back until all its bytes are in. */
export function useNativeChatImageOriginal(
  src: string | undefined,
  validatedSrc?: string,
  preload = false
): { src: string | undefined; blocked: boolean } {
  const pending = src !== validatedSrc && needsNativeChatImageInspection(src) ? src : undefined
  const [result, setResult] = useState<{ src: string; blocked: boolean }>()
  if (result && result.src !== pending) {
    setResult(undefined)
  }
  useEffect(() => {
    if (!pending) {
      return
    }
    const controller = new AbortController()
    void generateThumbnailWithSlot(pending, null, controller.signal).then(async ({ blocked }) => {
      if (preload && !blocked) {
        await preloadImage(pending, controller.signal)
      }
      if (!controller.signal.aborted) {
        setResult({ src: pending, blocked })
      }
    })
    return () => controller.abort()
  }, [pending, preload])
  if (pending && result?.src !== pending) {
    return { src: undefined, blocked: false }
  }
  const blocked = Boolean(pending && result?.blocked)
  return { src: blocked ? undefined : src, blocked }
}

/** Only a previously active annotation session can keep using its full original during a reread. */
export function useNotedImage(
  current: string | null,
  refreshing: string | undefined,
  noted: string | undefined
): string | undefined {
  const [active, setActive] = useState<string>()
  const pinned = noted === active && refreshing === active ? active : undefined
  const next = current === noted ? noted : pinned
  if (next !== active) {
    setActive(next)
  }
  return pinned
}

type ImageFrame = NativeChatMediaLoaded & { src: string }
type ViewerPicture = {
  key: string
  stepped: boolean
  frame: ImageFrame | null
}

/** Only a decoded frame matching the current original can be copied. */
export function useNativeChatImageFrame(
  key: string,
  { kind, src, validatedSrc, imageFailed, copySrc }: NativeChatMediaViewerProps
) {
  const [state, setState] = useState<ViewerPicture>({ key, stepped: false, frame: null })
  const frame = state.key === key ? state.frame : null
  // An offscreen tile has no verdict, but an unchanged reread can reuse this owner's decoded frame.
  const image = useNativeChatImageOriginal(
    kind === 'video' ? undefined : (src ?? undefined),
    frame?.src === src ? src : validatedSrc
  )
  if (state.key !== key) {
    setState({ key, stepped: true, frame: null })
  }
  const { stepped } = state
  useLayoutEffect(() => {
    if (frame?.src.startsWith('blob:')) {
      return holdLocalImageUrl(frame.src)
    }
    return undefined
  }, [frame])
  const onImageLoaded = useCallback(
    (loaded: ImageFrame | null) => setState({ key, stepped, frame: loaded }),
    [key, stepped]
  )
  return {
    frame,
    stepped,
    onImageLoaded,
    src: kind === 'video' ? src : (image.src ?? null),
    imageFailed: image.blocked || imageFailed,
    copySrc: frame?.src === copySrc && image.src === copySrc ? copySrc : undefined
  }
}

export type TilePreview = {
  key: string
  register: (key: string, src: string | null) => () => void
}

type ImageTile = { key: string; block: ImageRef; eligible: boolean }
type PreviewRegistration = { key: string; src: string | null }

/** Capture eligible identities in order. Only the selected original needs a viewer lease. */
export function useNativeChatImagePreviews(tiles: readonly ImageTile[]) {
  const [registrations, setRegistrations] = useState<ReadonlySet<PreviewRegistration>>(
    () => new Set()
  )
  const register = useCallback((key: string, src: string | null) => {
    const registration = { key, src }
    setRegistrations((current) => new Set(current).add(registration))
    return () => {
      setRegistrations((current) => {
        const next = new Set(current)
        next.delete(registration)
        return next
      })
    }
  }, [])
  const previews = useMemo(() => {
    const byKey = new Map<string, string | null>()
    for (const { key, src } of registrations) {
      // A repeated image stays usable as long as one mounted tile has validated it.
      if (src !== null || !byKey.has(key)) {
        byKey.set(key, src)
      }
    }
    return byKey
  }, [registrations])
  const [viewing, setViewing] = useNativeChatFollowedImage(tiles.map(({ block }) => block))
  const selected = viewing === null ? undefined : tiles[viewing]
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set())
  const [direction, setDirection] = useState(1)
  if (selected && !selected.eligible) {
    setViewing(null)
  }
  if (!selected && skipped.size) {
    setSkipped(new Set())
  }
  const eligible = tiles.filter((tile) => tile.eligible)
  const candidates = eligible.filter((tile) => previews.get(tile.key) !== null)
  const steps = selected
    ? eligible.filter(
        (tile) => tile === selected || (previews.get(tile.key) !== null && !skipped.has(tile.key))
      )
    : []
  const index = selected ? steps.indexOf(selected) : null
  const onIndexChange = (to: number | null): void => {
    setDirection(to !== null && index !== null && to < index ? -1 : 1)
    setViewing(to === null ? null : tiles.indexOf(steps[to]))
  }
  return {
    candidates,
    previews,
    register,
    selected,
    setViewing,
    viewer: {
      blocks: steps.map(({ block }) => block),
      index,
      validatedSrc: selected ? (previews.get(selected.key) ?? undefined) : undefined,
      onIndexChange,
      onImageRejected: () => {
        if (selected && index !== null) {
          setSkipped((current) => new Set(current).add(selected.key))
          const to = index + direction
          onIndexChange(steps[to] ? to : steps[index - direction] ? index - direction : null)
        }
      }
    }
  }
}
