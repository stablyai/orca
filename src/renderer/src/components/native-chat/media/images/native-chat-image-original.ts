import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import type { NativeChatMediaLoaded } from '../notes/native-chat-notes-handoff'
import { useNativeChatFollowedImage } from './native-chat-captured-image'
import type { ImageRef } from './transcript-image-source'
import {
  generateThumbnailWithSlot,
  needsNativeChatImageInspection
} from './native-chat-image-thumbnail-queue'

/** A file reread can replace the blob URL after its tile joined the viewer. */
export function useNativeChatImageOriginal(
  src: string | undefined,
  validatedSrc?: string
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
    void generateThumbnailWithSlot(pending, null, controller.signal).then(({ blocked }) => {
      if (!controller.signal.aborted) {
        setResult({ src: pending, blocked })
      }
    })
    return () => controller.abort()
  }, [pending])
  if (pending && result?.src !== pending) {
    return { src: undefined, blocked: false }
  }
  const blocked = Boolean(pending && result?.blocked)
  return { src: blocked ? undefined : src, blocked }
}

type ImageFrame = NativeChatMediaLoaded & { src: string }
type ViewerPicture = {
  key: string
  stepped: boolean
  frame: ImageFrame | null
  copyable?: boolean
}

/** The picture and its copy permission change together, only after a successful decode. */
export function useNativeChatImageFrame(key: string, copySrc?: string) {
  const [state, setState] = useState<ViewerPicture>({ key, stepped: false, frame: null })
  if (state.key !== key) {
    setState({ key, stepped: true, frame: null })
  }
  const { frame, stepped } = state
  useLayoutEffect(() => {
    if (frame?.src.startsWith('blob:')) {
      return holdLocalImageUrl(frame.src)
    }
    return undefined
  }, [frame])
  const onImageLoaded = (loaded: ImageFrame): void => {
    setState({ key, stepped, frame: loaded, copyable: loaded.src === copySrc })
  }
  return { frame, stepped, onImageLoaded, copySrc: state.copyable ? frame?.src : undefined }
}

export type TilePreview = {
  key: string
  register: (key: string, src: string | null) => () => void
}

type ImageTile = { key: string; block: ImageRef; eligible: boolean }

/** Capture eligible identities in order. Only the selected original needs a viewer lease. */
export function useNativeChatImagePreviews(tiles: readonly ImageTile[]) {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string | null>>(() => new Map())
  const register = useCallback((key: string, src: string | null) => {
    setPreviews((current) => new Map(current).set(key, src))
    return () => {
      setPreviews((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
    }
  }, [])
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
