import { useEffect, useId, useMemo, useRef } from 'react'
import type { CustomPet } from '../../../../shared/pets/pet-types'
import type { PetAnimationName } from './pet-animation'
import type { DetectedSpriteCacheEntry } from '@/store/slices/ui/pet-blob-cache'
import { buildSpriteAnimationCss, OFFLOADABLE_IMAGE_BACKGROUND } from './sprite-animation-css'

type Sprite = NonNullable<CustomPet['sprite']>

// Step the resolved sprite row past a one-frame window; pixelated rendering keeps fractional-scale edges crisp.
export function SpriteFrame({
  url,
  sprite,
  animate,
  maxSize,
  animationName,
  restartKey
}: {
  url: string
  sprite: Sprite
  animate: boolean
  maxSize: number
  animationName: PetAnimationName
  // Include in keyframes identity to restart same-row grabs at frame 0.
  restartKey: number
}): React.JSX.Element {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const anim =
    sprite.animations?.[animationName] ||
    (sprite.defaultAnimation && sprite.animations?.[sprite.defaultAnimation]) ||
    (sprite.animations ? Object.values(sprite.animations)[0] : undefined)
  const row = anim?.row ?? 0
  // steps(0) is invalid CSS; tolerate empty/invalid manifests with at least one frame.
  const frames = Math.max(1, anim?.frames ?? sprite.columns ?? 1)
  // Key by resolved track/grab generation so actual changes restart, but same-row fallbacks do not.
  const animKeyframesId = `${baseId}-${row}-${frames}-${restartKey}`
  // Allow fractional scaling so oversized frames fit the overlay.
  const scale = Math.min(maxSize / sprite.frameWidth, maxSize / sprite.frameHeight)
  const renderedW = sprite.frameWidth * scale
  const renderedH = sprite.frameHeight * scale
  const bgW = sprite.sheetWidth * scale
  const bgH = sprite.sheetHeight * scale
  const startY = -(row * sprite.frameHeight * scale)
  const { keyframesCss, animationCss } = buildSpriteAnimationCss({
    keyframesId: animKeyframesId,
    frames,
    fps: sprite.fps,
    frameWidth: sprite.frameWidth,
    scale,
    frameDurationsMs: anim?.frameDurationsMs,
    animate
  })
  return (
    <>
      <style>{keyframesCss}</style>
      <div style={{ width: renderedW, height: renderedH, overflow: 'hidden' }}>
        <div
          // A new element per animation: Chromium can keep showing the old frame when a paused one replaces a running one.
          key={animKeyframesId}
          style={{
            width: frames * renderedW,
            height: renderedH,
            backgroundImage: `url(${url}), ${OFFLOADABLE_IMAGE_BACKGROUND}`,
            backgroundRepeat: 'no-repeat',
            backgroundSize: `${bgW}px ${bgH}px`,
            backgroundPosition: `0px ${startY}px`,
            imageRendering: 'pixelated',
            animation: frames > 1 ? animationCss : 'none'
          }}
        />
      </div>
    </>
  )
}

// Without manifest dimensions, draw detected irregular frames on canvas and pause rAF for hidden/reduced-motion views.
export function DetectedSpriteFrame({
  detected,
  animate,
  maxSize
}: {
  detected: DetectedSpriteCacheEntry
  animate: boolean
  maxSize: number
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const frameIndexRef = useRef(0)
  const lastTimeRef = useRef(0)
  const fps = detected.fps > 0 ? detected.fps : 8

  // Use one footprint for the largest scaled frame so the hit area hugs the pet without per-frame jitter.
  const { footprintW, footprintH } = useMemo(() => {
    let w = 0
    let h = 0
    for (const f of detected.frames) {
      const s = Math.min(maxSize / f.w, maxSize / f.h)
      w = Math.max(w, f.w * s)
      h = Math.max(h, f.h * s)
    }
    return { footprintW: Math.max(1, Math.round(w)), footprintH: Math.max(1, Math.round(h)) }
  }, [detected, maxSize])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return
    }
    canvas.width = footprintW
    canvas.height = footprintH
    frameIndexRef.current = 0
    lastTimeRef.current = 0
    if (detected.frames.length === 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    let raf = 0
    const draw = (): void => {
      const f = detected.frames[frameIndexRef.current % detected.frames.length]
      const bmp = detected.bitmaps[frameIndexRef.current % detected.bitmaps.length]
      if (!f || !bmp) {
        return
      }
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      const scale = Math.min(maxSize / f.w, maxSize / f.h)
      const w = f.w * scale
      const h = f.h * scale
      ctx.drawImage(bmp, (footprintW - w) / 2, (footprintH - h) / 2, w, h)
    }
    const tick = (now: number): void => {
      const dt = now - lastTimeRef.current
      if (dt >= 1000 / fps) {
        lastTimeRef.current = now
        frameIndexRef.current = (frameIndexRef.current + 1) % detected.frames.length
        draw()
      }
      if (animate) {
        raf = requestAnimationFrame(tick)
      }
    }
    draw()
    if (animate && detected.frames.length === 1) {
      canvas.addEventListener('contextrestored', draw)
      return () => canvas.removeEventListener('contextrestored', draw)
    }
    if (animate) {
      lastTimeRef.current = performance.now()
      raf = requestAnimationFrame(tick)
    }
    return () => {
      if (raf) {
        cancelAnimationFrame(raf)
      }
    }
  }, [detected, animate, footprintW, footprintH, maxSize, fps])

  useEffect(() => {
    const canvas = canvasRef.current
    return () => {
      if (canvas) {
        canvas.width = 0
        canvas.height = 0
      }
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      style={{ width: footprintW, height: footprintH, imageRendering: 'pixelated' }}
    />
  )
}
