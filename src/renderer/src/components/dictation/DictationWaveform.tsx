import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { cn } from '@/lib/class-names'
import { createDictationWaveformTrace } from './dictation-waveform-trace'

// Theme and too-loud colors come from CSS; reading them every frame would force a style pass.
const COLOR_REFRESH_MS = 200

type DictationWaveformProps = {
  level: number
  /** Follows the voice; otherwise the trace holds still and a highlight sweeps it. */
  active: boolean
  paused?: boolean
  /** Sets the width. */
  className?: string
}

/** The voice of the last few seconds, scrolling left as it is heard. */
export function DictationWaveform({ level, active, paused, className }: DictationWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [trace] = useState(createDictationWaveformTrace)
  const reducedMotion = usePrefersReducedMotion()
  const size = useRef({ width: 0, height: 0 })
  const colorReadAt = useRef(Number.NEGATIVE_INFINITY)

  const paint = useEffectEvent((now: number): void => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context || size.current.width === 0) {
      return
    }
    if (reducedMotion || now - colorReadAt.current >= COLOR_REFRESH_MS) {
      colorReadAt.current = now
      context.fillStyle = getComputedStyle(canvas).color
    }
    const frame = { context, ...size.current, level, active }
    if (reducedMotion) {
      trace.drawStill(frame)
    } else {
      trace.draw(frame, now)
    }
  })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = canvas
      const scale = window.devicePixelRatio || 1
      size.current = { width, height }
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      canvas.getContext('2d')?.setTransform(scale, 0, 0, scale, 0, 0)
      // Resizing clears the canvas and its fill color.
      colorReadAt.current = Number.NEGATIVE_INFINITY
      paint(performance.now())
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (reducedMotion || paused) {
      return
    }
    let frame = requestAnimationFrame(function tick(now) {
      paint(now)
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [reducedMotion, paused])

  useEffect(() => {
    if (reducedMotion) {
      paint(performance.now())
    }
  }, [reducedMotion, level, active, className])

  return (
    <span
      data-testid="dictation-waveform"
      aria-hidden="true"
      className={cn(
        'relative h-6 min-w-0 shrink-0 [mask-image:linear-gradient(to_right,transparent,black_24px)]',
        className
      )}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
    </span>
  )
}
