import { useEffect, useState, useSyncExternalStore } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import type { BotAvatarVariants } from '../../../../shared/bot-avatar'
import { squareAvatarPng } from './bot-avatar-upload'

function subscribeMotion(listener: () => void): () => void {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  media?.addEventListener('change', listener)
  return () => media?.removeEventListener('change', listener)
}

const noMotion = (): (() => void) => () => {}
const never = (): boolean => false

function mediaType(original: string): string {
  if (original.startsWith('R0lG')) {
    return 'image/gif'
  }
  return original.startsWith('UklG') ? 'image/webp' : 'image/png'
}

// Decode a working file only once per cached upload. An undecodable file leaves the idle pose.
const workingFrames = new WeakMap<BotAvatarVariants, Promise<string | null>>()
async function workingFrame(original: string): Promise<string> {
  const bytes = decodeBase64Bytes(original)
  const png = await squareAvatarPng(new Blob([bytes], { type: mediaType(original) }))
  return `data:image/png;base64,${png}`
}

/** Changing the image source, rather than disabling CSS animations, also stops animated rasters. */
export function useBotPictureSrc(
  poster: string | null,
  variants?: BotAvatarVariants,
  working = false
): string | null {
  const reduced = useSyncExternalStore(
    variants ? subscribeMotion : noMotion,
    variants ? readPrefersReducedMotion : never,
    never
  )
  const [frame, setFrame] = useState<{ for: BotAvatarVariants; src: string | null } | null>(null)
  useEffect(() => {
    if (!working || !variants?.working) {
      return
    }
    let live = true
    const read = workingFrames.get(variants) ?? workingFrame(variants.working).catch(() => null)
    workingFrames.set(variants, read)
    void read.then((src) => {
      if (live) {
        setFrame({ for: variants, src })
      }
    })
    return () => {
      live = false
    }
  }, [variants, working])

  if (working && variants?.working) {
    if (frame?.for !== variants || !frame.src) {
      return poster
    }
    return reduced ? frame.src : `data:${mediaType(variants.working)};base64,${variants.working}`
  }
  return reduced || !variants?.idle
    ? poster
    : `data:${mediaType(variants.idle)};base64,${variants.idle}`
}
