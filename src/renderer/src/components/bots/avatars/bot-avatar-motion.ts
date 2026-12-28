import { useEffect, useState, useSyncExternalStore } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { type BotAvatarPose, type BotAvatarVariants, botAvatarVariantUrl } from '#shared/bot-avatar'
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { squareAvatarPng } from '@/lib/bots/avatars/bot-avatar-upload'

function subscribeMotion(listener: () => void): () => void {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  media?.addEventListener('change', listener)
  return () => media?.removeEventListener('change', listener)
}

const never = (): boolean => false

/** "Needs you" and "Done" can last for days, so they play this long, then hold their first frame. */
const BRIEF_POSE_MS = 10_000

const animationsOn = (settings: { experimentalBotAvatarAnimations?: boolean } | null): boolean =>
  settings?.experimentalBotAvatarAnimations === true

export function botAvatarAnimationsOn(): boolean {
  return animationsOn(useAppStore.getState().settings)
}

/** Settings > Experimental; read only where a picture could animate. */
export function useBotAvatarAnimations(when = true): boolean {
  return useAppStoreKeyWhen(when, 'settings', animationsOn, false)
}

// Decode each animation only once per cached upload. An undecodable one leaves the still.
type PoseFrames = Partial<Record<BotAvatarPose, Promise<string | null>>>
const poseFrames = new WeakMap<BotAvatarVariants, PoseFrames>()

async function firstFrame(original: string): Promise<string> {
  const png = await squareAvatarPng(new Blob([decodeBase64Bytes(original)]))
  return `data:image/png;base64,${png}`
}

function readPoseFrame(
  variants: BotAvatarVariants,
  pose: BotAvatarPose,
  original: string
): Promise<string | null> {
  const frames = poseFrames.get(variants) ?? {}
  poseFrames.set(variants, frames)
  return (frames[pose] ??= firstFrame(original).catch(() => null))
}

/** The still at rest; the pose's animation while the bot is in it. Changing the image source, rather
 *  than disabling CSS animations, is what stops an animated raster. */
export function useBotPictureSrc(
  poster: string | null,
  variants: BotAvatarVariants | undefined,
  pose: BotAvatarPose | null
): string | null {
  const own = pose && variants?.[pose]
  const on = useBotAvatarAnimations(Boolean(own))
  const original = (on && own) || null
  const reduced = useSyncExternalStore(
    original ? subscribeMotion : subscribeToNothing,
    original ? readPrefersReducedMotion : never,
    never
  )
  const [frame, setFrame] = useState<{ of: string; src: string | null } | null>(null)
  const [ended, setEnded] = useState(false)
  useEffect(() => {
    if (!original || !variants || !pose) {
      return
    }
    let live = true
    void readPoseFrame(variants, pose, original).then((src) => {
      if (live) {
        setFrame({ of: original, src })
      }
    })
    return () => {
      live = false
    }
  }, [variants, pose, original])
  const brief = original !== null && pose !== 'working'
  useEffect(() => {
    if (!brief) {
      return
    }
    const timer = setTimeout(() => setEnded(true), BRIEF_POSE_MS)
    return () => {
      clearTimeout(timer)
      setEnded(false)
    }
  }, [brief, pose, original])

  if (!original || frame?.of !== original || !frame.src) {
    return poster
  }
  return reduced || (brief && ended) ? frame.src : botAvatarVariantUrl(original)
}
