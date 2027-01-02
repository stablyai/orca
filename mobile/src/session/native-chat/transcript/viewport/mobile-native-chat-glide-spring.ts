/** Critically damped, in 1/s: a line is home in about 200 ms, and a stream of them rises evenly. */
const STIFFNESS = 26
const GLIDE_MS = 320
const SAMPLES = 20

type Motion = { offset: number; velocity: number }

/** One spring on one element. A retarget goes on from where it is, at the speed it has. */
export function createMobileNativeChatGlideSpring(onRest: () => void) {
  let node: HTMLElement | null = null
  let motion: Animation | null = null
  let from: Motion = { offset: 0, velocity: 0 }
  let held = false

  const at = (ms: number): Motion => {
    const t = ms / 1000
    const rise = from.velocity + STIFFNESS * from.offset
    const decay = Math.exp(-STIFFNESS * t)
    return {
      offset: (from.offset + rise * t) * decay,
      velocity: (rise - STIFFNESS * (from.offset + rise * t)) * decay
    }
  }
  /** Where the compositor has it now, which a long script does not hold back. */
  const elapsed = (playing: Animation): number =>
    held || playing.startTime === null
      ? Number(playing.currentTime)
      : performance.now() - Number(playing.startTime)
  const now = (): Motion => {
    const ms = motion ? elapsed(motion) : GLIDE_MS
    return ms < GLIDE_MS ? at(ms) : { offset: 0, velocity: 0 }
  }
  const stop = (): void => {
    if (motion) {
      motion.cancel()
      motion = null
      onRest()
    }
  }
  const start = (element: HTMLElement, next: Motion): void => {
    const last = motion
    node = element
    from = next
    const frames = Array.from({ length: SAMPLES }, (_, i) => ({
      transform: `translateY(${at((i / SAMPLES) * GLIDE_MS).offset}px)`
    }))
    const playing = element.animate([...frames, { transform: 'translateY(0px)' }], {
      duration: GLIDE_MS,
      fill: 'backwards'
    })
    // A finish already queued by the motion this one replaces must not end it.
    playing.onfinish = () => {
      if (motion === playing) {
        stop()
      }
    }
    if (held) {
      playing.pause()
    } else {
      // Not the frame's start: the script since then would be cut off the glide.
      playing.startTime = performance.now()
    }
    motion = playing
    last?.cancel()
  }
  return {
    offset: () => now().offset,
    push: (element: HTMLElement, by: number): void => {
      const { offset, velocity } = now()
      start(element, { offset: offset + by, velocity: held ? 0 : velocity })
    },
    hold: (): void => {
      const ms = motion && elapsed(motion)
      held = true
      if (motion && ms !== null) {
        motion.pause()
        motion.currentTime = Math.min(ms, GLIDE_MS)
      }
    },
    release: (): void => {
      const { offset } = now()
      held = false
      if (motion && node) {
        start(node, { offset, velocity: 0 })
      }
    },
    running: () => motion,
    stop
  }
}
