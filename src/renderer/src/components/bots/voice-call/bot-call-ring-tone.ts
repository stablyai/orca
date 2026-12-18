// A phone-style ring (two short bursts, then a pause) synthesized with WebAudio, so no asset ships.
import { BOT_CALL_RING_MS } from '../../../../../shared/bots/bot-voice-call'

const BURST_S = 0.4
const GAP_S = 0.2
const CYCLE_S = 3
const VOLUME = 0.12

/** Schedules one ring cycle at `start` on the context's clock. */
function scheduleRing(context: AudioContext, gain: GainNode, start: number): void {
  for (const frequency of [440, 480]) {
    const oscillator = context.createOscillator()
    oscillator.frequency.value = frequency
    oscillator.connect(gain)
    oscillator.start(start)
    oscillator.stop(start + 2 * BURST_S + GAP_S)
  }
  gain.gain.setValueAtTime(VOLUME, start)
  gain.gain.setValueAtTime(0, start + BURST_S)
  gain.gain.setValueAtTime(VOLUME, start + BURST_S + GAP_S)
  gain.gain.setValueAtTime(0, start + 2 * BURST_S + GAP_S)
}

/** Rings for as long as a call can ring, or until the returned stop runs. */
export function startBotCallRingTone(): () => void {
  const context = new AudioContext()
  const gain = context.createGain()
  gain.gain.value = 0
  gain.connect(context.destination)
  // Every cycle is scheduled up front on the audio clock: no timer runs while the call rings.
  const first = context.currentTime
  for (let offset = 0; offset * 1000 < BOT_CALL_RING_MS; offset += CYCLE_S) {
    scheduleRing(context, gain, first + offset)
  }
  return () => {
    void context.close()
  }
}
