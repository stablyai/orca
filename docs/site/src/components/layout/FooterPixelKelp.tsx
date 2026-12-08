'use client'

import { useEffect, useRef } from 'react'
import siteChrome from './site-chrome.json'

const { pixelSize: PIXEL_SIZE, stalks: STALKS, palettes: PALETTES } = siteChrome.footer.pixelKelp

/**
 * Retro 16-bit swaying pixel-art kelp framing the footer edges.
 * Shared chrome config lives in `./site-chrome.json` (kept in sync with
 * `stablyai/orca-marketing-website/src/components/layout/site-chrome.json`).
 * Only animates while the footer is visible in the viewport (and the tab is
 * active), and renders a single static frame for `prefers-reduced-motion`.
 */
export function FooterPixelKelp() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) {
      return
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const loop: {
      width: number
      height: number
      inView: boolean
      rafId: number
      lastTime: number | null
      elapsed: number
    } = {
      width: 0,
      height: 0,
      inView: false,
      rafId: 0,
      lastTime: null,
      elapsed: 0
    }

    const bubbles = [
      { frac: 0.055, y: 0.8, speed: 0.14, phase: 0.4 },
      { frac: 0.942, y: 0.5, speed: 0.12, phase: 2.2 }
    ]

    const draw = (t: number) => {
      ctx.clearRect(0, 0, loop.width, loop.height)
      for (const s of STALKS) {
        const baseX = Math.round(s.frac * loop.width)
        const stalkH = Math.round(s.height * loop.height)
        const palette = PALETTES[s.shade] ?? PALETTES[0]!
        const col = palette[0]!
        const hi = palette[1]!
        for (let dy = 0; dy < stalkH; dy++) {
          const progress = dy / Math.max(1, stalkH)
          const sway = Math.sin(t * 1.2 + s.phase + dy * 0.16) * (0.8 + progress * 3)
          const px = Math.round(baseX + sway)
          const py = loop.height - 1 - dy
          const leafW = dy % 5 === 0 && dy > 4 ? 3 : 2
          ctx.fillStyle = col
          ctx.fillRect(px, py, leafW, 1)
          if (dy % 3 === 0) {
            ctx.fillStyle = hi
            ctx.fillRect(px, py, 1, 1)
          }
        }
      }
      for (const b of bubbles) {
        const bx = Math.round(b.frac * loop.width + Math.sin(t * 2 + b.phase) * 2)
        const by = Math.round(b.y * loop.height)
        ctx.fillStyle = 'rgba(126, 226, 242, 0.35)'
        ctx.fillRect(bx, by, 1, 1)
      }
    }

    const tick = (now: number) => {
      if (loop.lastTime !== null) {
        const dt = Math.min((now - loop.lastTime) / 1000, 0.05)
        loop.elapsed += dt
        for (const b of bubbles) {
          b.y -= b.speed * dt
          if (b.y < 0.08) {
            b.y = 0.95
          }
        }
        draw(loop.elapsed)
      }
      loop.lastTime = now
      loop.rafId = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      cancelAnimationFrame(loop.rafId)
      loop.rafId = 0
      loop.lastTime = null
      if (loop.inView && !document.hidden && !reducedMotion.matches) {
        loop.rafId = requestAnimationFrame(tick)
      } else {
        draw(loop.elapsed)
      }
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      loop.width = Math.max(120, Math.ceil(rect.width / PIXEL_SIZE))
      loop.height = Math.max(60, Math.ceil(rect.height / PIXEL_SIZE))
      canvas.width = loop.width
      canvas.height = loop.height
      draw(loop.elapsed)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const nextInView = entries.some((e) => e.isIntersecting)
        if (nextInView !== loop.inView) {
          loop.inView = nextInView
          syncLoop()
        }
      },
      { rootMargin: '120px' }
    )
    observer.observe(canvas)

    resize()
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', syncLoop)
    reducedMotion.addEventListener('change', syncLoop)

    return () => {
      cancelAnimationFrame(loop.rafId)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', syncLoop)
      reducedMotion.removeEventListener('change', syncLoop)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-nosnippet=""
      className="pointer-events-none absolute inset-0 h-full w-full opacity-70"
      style={{
        imageRendering: 'pixelated',
        maskImage:
          'linear-gradient(to top, rgba(0,0,0,1) 0%, rgba(0,0,0,0.8) 55%, rgba(0,0,0,0) 100%)',
        WebkitMaskImage:
          'linear-gradient(to top, rgba(0,0,0,1) 0%, rgba(0,0,0,0.8) 55%, rgba(0,0,0,0) 100%)'
      }}
    />
  )
}
