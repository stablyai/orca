// A phone-style ring (two short bursts, then a pause) synthesized with WebAudio, so no asset ships.
const BURST_S = 0.4
const GAP_S = 0.2
const CYCLE_MS = 3_000
const VOLUME = 0.12

function ringOnce(context: AudioContext): void {
  const gain = context.createGain()
  gain.gain.value = 0
  gain.connect(context.destination)
  for (const frequency of [440, 480]) {
    const oscillator = context.createOscillator()
    oscillator.frequency.value = frequency
    oscillator.connect(gain)
    oscillator.start()
    oscillator.stop(context.currentTime + 2 * BURST_S + GAP_S)
  }
  const start = context.currentTime
  gain.gain.setValueAtTime(VOLUME, start)
  gain.gain.setValueAtTime(0, start + BURST_S)
  gain.gain.setValueAtTime(VOLUME, start + BURST_S + GAP_S)
  gain.gain.setValueAtTime(0, start + 2 * BURST_S + GAP_S)
}

/** Rings until the returned stop runs. */
export function startBotCallRingTone(): () => void {
  const context = new AudioContext()
  ringOnce(context)
  const interval = window.setInterval(() => ringOnce(context), CYCLE_MS)
  return () => {
    window.clearInterval(interval)
    void context.close()
  }
}
