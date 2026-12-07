'use client'

import { useEffect, useRef } from 'react'

const PIXEL_SIZE = 4

const STALKS = [
  { frac: 0.025, height: 0.62, phase: 0.3, shade: 0 },
  { frac: 0.045, height: 0.8, phase: 1.4, shade: 1 },
  { frac: 0.07, height: 0.48, phase: 2.6, shade: 2 },
  { frac: 0.105, height: 0.34, phase: 0.9, shade: 0 },
  { frac: 0.885, height: 0.36, phase: 2.1, shade: 0 },
  { frac: 0.92, height: 0.56, phase: 0.5, shade: 2 },
  { frac: 0.95, height: 0.82, phase: 1.9, shade: 1 },
  { frac: 0.975, height: 0.58, phase: 3.1, shade: 0 }
] as const

const PALETTES: readonly (readonly [string, string])[] = [
  ['#0c332b', '#145245'],
  ['#104037', '#1c6b5a'],
  ['#0e3b30', '#18614e']
]

/**
 * Retro 16-bit swaying pixel-art kelp framing the footer edges.
 * Only animates while the footer is visible in the viewport (and the tab is
 * active), and renders a single static frame for `prefers-reduced-motion`.
 */
export function FooterPixelKelp() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0
    let height = 0
    let inView = false
    let rafId = 0
    let lastTime: number | null = null
    let elapsed = 0

    const bubbles = [
      { frac: 0.055, y: 0.8, speed: 0.14, phase: 0.4 },
      { frac: 0.942, y: 0.5, speed: 0.12, phase: 2.2 }
    ]

    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, height)
      for (const s of STALKS) {
        const baseX = Math.round(s.frac * width)
        const stalkH = Math.round(s.height * height)
        const [col, hi] = PALETTES[s.shade]!
        for (let dy = 0; dy < stalkH; dy++) {
          const progress = dy / Math.max(1, stalkH)
          const sway = Math.sin(t * 1.2 + s.phase + dy * 0.16) * (0.8 + progress * 3.0)
          const px = Math.round(baseX + sway)
          const py = height - 1 - dy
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
        const bx = Math.round(b.frac * width + Math.sin(t * 2 + b.phase) * 2)
        const by = Math.round(b.y * height)
        ctx.fillStyle = 'rgba(126, 226, 242, 0.35)'
        ctx.fillRect(bx, by, 1, 1)
      }
    }

    const tick = (now: number) => {
      if (lastTime !== null) {
        const dt = Math.min((now - lastTime) / 1000, 0.05)
        elapsed += dt
        for (const b of bubbles) {
          b.y -= b.speed * dt
          if (b.y < 0.08) b.y = 0.95
        }
        draw(elapsed)
      }
      lastTime = now
      rafId = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      cancelAnimationFrame(rafId)
      rafId = 0
      lastTime = null
      if (inView && !document.hidden && !reducedMotion.matches) {
        rafId = requestAnimationFrame(tick)
      } else {
        draw(elapsed)
      }
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(120, Math.ceil(rect.width / PIXEL_SIZE))
      height = Math.max(60, Math.ceil(rect.height / PIXEL_SIZE))
      canvas.width = width
      canvas.height = height
      draw(elapsed)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const nextInView = entries.some((e) => e.isIntersecting)
        if (nextInView !== inView) {
          inView = nextInView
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
      cancelAnimationFrame(rafId)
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
