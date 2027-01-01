import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Animated, Easing, Platform } from 'react-native'
import {
  cubicBezierCss,
  REDUCED_MOTION_FADE_MS,
  SHEET_CURVE
} from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
const ZOOM_OPEN_MS = 300
const ZOOM_CLOSE_MS = 250
const ZOOM_EASING = cubicBezierCss(SHEET_CURVE)
// Later than this the backdrop already hides the thumbnail, so the picture is simply there.
const ZOOM_WAIT_MS = 150

/** The thumbnail's picture, and the part of it the thumbnail shows. */
type Thumbnail = { node: HTMLElement; frame: DOMRect; covers: boolean; radius: number }

/** The thumbnail while it is on screen to zoom from; `source` gives the element it is drawn in. */
function shownThumbnail(source: (() => unknown) | undefined): Thumbnail | null {
  const node = source?.()
  const picture = node instanceof HTMLElement ? node.querySelector('img') : null
  if (!(node instanceof HTMLElement) || !picture) {
    return null
  }
  const frame = picture.getBoundingClientRect()
  const x = frame.left + frame.width / 2
  const y = frame.top + frame.height / 2
  if (frame.width < 1 || x < 0 || x > window.innerWidth || y < 0 || y > window.innerHeight) {
    return null
  }
  const corner = getComputedStyle(picture.parentElement ?? node).borderTopLeftRadius
  return {
    node,
    frame,
    covers: getComputedStyle(picture).objectFit === 'cover',
    radius: Number.parseFloat(corner) || 0
  }
}

/** How `slide` is moved and cut for the image in it to lie over the thumbnail, and the same cut at rest. */
function overThumbnail(slide: HTMLElement, { frame, covers, radius }: Thumbnail) {
  const image = slide.querySelector('img')?.getBoundingClientRect()
  const own = slide.getBoundingClientRect()
  if (!image || image.width < 1 || image.height < 1) {
    return null
  }
  const across = frame.width / image.width
  const down = frame.height / image.height
  const scale = covers ? Math.max(across, down) : Math.min(across, down)
  const width = Math.min(image.width, frame.width / scale)
  const height = Math.min(image.height, frame.height / scale)
  const bars =
    Math.abs(frame.width - image.width * scale) + Math.abs(frame.height - image.height * scale)
  const left = image.left - own.left
  const top = image.top - own.top
  const cut = (w: number, h: number, round: number) => {
    const x = left + (image.width - w) / 2
    const y = top + (image.height - h) / 2
    return `inset(${y}px ${own.width - x - w}px ${own.height - y - h}px ${x}px round ${round}px)`
  }
  const x = frame.left + frame.width / 2 - own.left - scale * (left + image.width / 2)
  const y = frame.top + frame.height / 2 - own.top - scale * (top + image.height / 2)
  return {
    over: {
      transform: `translate(${x}px, ${y}px) scale(${scale})`,
      // A picture with bars beside it shows its own corners.
      clipPath: cut(width, height, covers || bars < 1 ? radius / scale : 0)
    },
    rest: { transform: 'none', clipPath: cut(image.width, image.height, 0) }
  }
}

/**
 * Brings the viewer in and out: its picture grows out of the thumbnail and goes back into it, over a
 * fading backdrop. Without a thumbnail on screen, and under Reduce Motion, it fades with the backdrop.
 * A close mid-open turns around from where it is, and the caller unmounts the viewer after it.
 */
export function useViewerPresence(
  slideRef: RefObject<HTMLDivElement | null>,
  thumbnail: (() => unknown) | undefined,
  onClose: () => void
) {
  const reducedMotion = useReduceMotion()
  const [zoomsIn] = useState(() => !reducedMotion && shownThumbnail(thumbnail) !== null)
  const shown = useRef(new Animated.Value(0)).current
  const stage = useRef(new Animated.Value(zoomsIn ? 1 : 0)).current
  const closing = useRef(false)
  const mountedAt = useRef(0)
  const zoom = useRef<{ animation: Animation; end: () => void } | null>(null)

  const run = (values: Animated.Value[], toValue: number, ms: number) =>
    Animated.parallel(
      values.map((value) =>
        Animated.timing(value, {
          toValue,
          duration: reducedMotion ? REDUCED_MOTION_FADE_MS : ms,
          easing: VIEWER_EASING,
          useNativeDriver: Platform.OS !== 'web'
        })
      )
    )

  useLayoutEffect(() => {
    mountedAt.current = performance.now()
    return () => zoom.current?.end()
  }, [])
  useEffect(() => {
    if (closing.current) {
      return
    }
    const opening = run([shown, stage], 1, VIEWER_OPEN_MS)
    opening.start()
    return () => opening.stop()
  }, [reducedMotion, shown, stage])

  /** Plays the picture between the thumbnail and its place, with the thumbnail itself out of sight. */
  const play = (from: Thumbnail, to: 'rest' | 'over', ms: number, onDone?: () => void): boolean => {
    const slide = slideRef.current
    if (!slide) {
      return false
    }
    // A turn starts from what shows now, measured before the motion under way lets go.
    const { transform, clipPath } = getComputedStyle(slide)
    const underway = slide.getAnimations()
    zoom.current?.end()
    for (const step of underway) {
      step.cancel()
    }
    const places = overThumbnail(slide, from)
    if (!places) {
      return false
    }
    const start =
      underway.length > 0 ? { transform, clipPath } : to === 'rest' ? places.over : places.rest
    from.node.style.visibility = 'hidden'
    const animation = slide.animate([start, places[to]], {
      duration: ms,
      easing: ZOOM_EASING,
      fill: 'both'
    })
    const end = () => {
      animation.onfinish = animation.oncancel = null
      animation.cancel()
      from.node.style.visibility = ''
      zoom.current = null
    }
    zoom.current = { animation, end }
    // A step to another picture cancels it, and a close must complete all the same.
    animation.onfinish = animation.oncancel = onDone ?? end
    return true
  }

  return {
    backdropStyle: { opacity: shown },
    stageStyle: {
      opacity: stage,
      transform: [
        {
          scale: reducedMotion
            ? 1
            : stage.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] })
        }
      ]
    },
    /** The picture is laid out where it will rest. */
    onPlaced: () => {
      const from = zoomsIn && !closing.current ? shownThumbnail(thumbnail) : null
      if (from && mountedAt.current !== 0 && performance.now() - mountedAt.current < ZOOM_WAIT_MS) {
        play(from, 'rest', ZOOM_OPEN_MS)
      }
      mountedAt.current = 0
    },
    close: () => {
      if (closing.current) {
        return
      }
      closing.current = true
      const to = reducedMotion ? null : shownThumbnail(thumbnail)
      if (to && play(to, 'over', ZOOM_CLOSE_MS, onClose)) {
        run([shown], 0, ZOOM_CLOSE_MS).start()
        return
      }
      run([shown, stage], 0, VIEWER_CLOSE_MS).start(({ finished }) => {
        if (finished) {
          onClose()
        }
      })
    }
  }
}
