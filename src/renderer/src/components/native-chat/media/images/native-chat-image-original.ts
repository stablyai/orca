import { useCallback, useEffect, useState } from 'react'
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

export type TilePreview = {
  key: string
  register: (key: string, src: string | null) => () => void
  mode?: 'viewer' | 'folded'
}

type ImageTile = { key: string; block: ImageRef }

/** A missing verdict can be a reread. Only a confirmed rejection (null) closes a selected tile. */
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
  const validatedSrc = selected && previews.get(selected.key)
  if (validatedSrc === null) {
    setViewing(null)
  }
  const ready = tiles.flatMap((tile) => {
    const src = previews.get(tile.key)
    return src ? [{ ...tile, validatedSrc: src }] : []
  })
  const steps = tiles.filter((tile) => tile === selected || previews.get(tile.key))
  return {
    ready,
    register,
    selected,
    setViewing,
    viewer: {
      blocks: steps.map(({ block }) => block),
      index: selected ? steps.indexOf(selected) : null,
      validatedSrc: validatedSrc ?? null,
      onIndexChange: (index: number | null) =>
        setViewing(index === null ? null : tiles.indexOf(steps[index]))
    }
  }
}
