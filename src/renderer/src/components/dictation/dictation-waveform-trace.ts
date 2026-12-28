const BAR_WIDTH = 2
const BAR_PITCH = 4
const STEP_MS = 60
const TRACE_BARS = 256
const REST_ALPHA = 0.35
const SWEEP_MS = 1400
// A stalled or hidden window resumes where it was instead of fast-forwarding.
const MAX_FRAME_MS = 250

export type DictationWaveformFrame = {
  context: CanvasRenderingContext2D
  width: number
  height: number
  level: number
  active: boolean
}

/** Quiet speech still has to read as speech, so low levels get more of the height. */
const loudness = (level: number): number => Math.min(1, Math.max(0, level)) ** 0.55

/** The last few seconds of voice, newest at the right: bars while speaking, a rippling dotted line in silence. */
export function createDictationWaveformTrace() {
  const bars = new Float32Array(TRACE_BARS)
  let head = 0
  let shown = 0
  let peak = 0
  let still = 0
  let sinceStep = 0
  let lastAt: number | null = null

  const barAt = (age: number): number => bars[(head - 1 - age + TRACE_BARS * 2) % TRACE_BARS]

  function advance(now: number, level: number): void {
    sinceStep += Math.min(MAX_FRAME_MS, now - (lastAt ?? now))
    // Levels come faster than bars, so each bar takes the loudest since the last.
    peak = Math.max(peak, level)
    while (sinceStep >= STEP_MS) {
      sinceStep -= STEP_MS
      const target = loudness(peak)
      peak = level
      shown += (target - shown) * (target > shown ? 0.9 : 0.6)
      bars[head] = shown
      head = (head + 1) % TRACE_BARS
    }
  }

  function drawBars(
    { context, width, height }: DictationWaveformFrame,
    offset: number,
    bar: (age: number, x: number) => { size: number; alpha: number }
  ): void {
    context.clearRect(0, 0, width, height)
    const count = Math.min(TRACE_BARS, Math.ceil(width / BAR_PITCH) + 1)
    for (let age = 0; age < count; age++) {
      const x = width - BAR_WIDTH - age * BAR_PITCH - offset + BAR_PITCH
      const { size, alpha } = bar(age, x)
      const barHeight = BAR_WIDTH + size * (height - BAR_WIDTH)
      context.globalAlpha = alpha
      context.beginPath()
      context.roundRect(x, (height - barHeight) / 2, BAR_WIDTH, barHeight, BAR_WIDTH / 2)
      context.fill()
    }
    context.globalAlpha = 1
  }

  return {
    draw(frame: DictationWaveformFrame, now: number): void {
      if (frame.active) {
        advance(now, frame.level)
      }
      lastAt = now
      const { width, active } = frame
      const sweepX = ((now % SWEEP_MS) / SWEEP_MS) * (width + 80) - 40
      drawBars(frame, (sinceStep / STEP_MS) * BAR_PITCH, (age, x) => {
        const voice = barAt(age)
        if (!active) {
          const near = Math.max(0, 1 - Math.abs(x - sweepX) / 40)
          return { size: voice, alpha: REST_ALPHA + (1 - REST_ALPHA) * near }
        }
        const ripple = Math.max(0, Math.sin(now / 260 - age * 0.32)) ** 3 * (1 - voice)
        return {
          size: Math.max(voice, ripple * 0.14),
          alpha: Math.min(1, REST_ALPHA + voice + ripple * 0.35)
        }
      })
    },
    /** Reduced motion: bars grow with the voice in place; nothing scrolls, ripples or sweeps. */
    drawStill(frame: DictationWaveformFrame): void {
      // Falls slowly, so the gaps between syllables don't make it flicker.
      still = frame.active ? Math.max(loudness(frame.level), still * 0.8) : 0
      const voice = still
      drawBars(frame, BAR_PITCH, (age) => ({
        size: voice * (0.55 + 0.45 * Math.sin(age * 1.7) * Math.cos(age * 0.6)),
        alpha: REST_ALPHA + (1 - REST_ALPHA) * voice
      }))
    }
  }
}
