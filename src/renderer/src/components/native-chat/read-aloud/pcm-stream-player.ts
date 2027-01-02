const SAMPLE_RATE = 24_000
// Rides out a busy CPU before the first sound, and after the queue runs dry.
const LEAD_SECONDS = 0.25

export type PcmStreamPlayer = {
  /** Queues 16-bit mono samples right after what is already queued. */
  push: (samples: Uint8Array) => void
  /** Resolves when everything queued so far has been heard. */
  drained: () => Promise<void>
  close: () => void
}

export function createPcmStreamPlayer(): PcmStreamPlayer {
  const context = new AudioContext({ sampleRate: SAMPLE_RATE })
  let playsUntil = 0
  return {
    push(samples) {
      const input = new DataView(samples.buffer, samples.byteOffset, samples.byteLength)
      const buffer = context.createBuffer(1, samples.byteLength / 2, SAMPLE_RATE)
      const channel = buffer.getChannelData(0)
      for (let index = 0; index < channel.length; index += 1) {
        channel[index] = input.getInt16(index * 2, true) / 32_768
      }
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      if (playsUntil <= context.currentTime) {
        playsUntil = context.currentTime + LEAD_SECONDS
      }
      source.start(playsUntil)
      playsUntil += buffer.duration
    },
    drained: () =>
      new Promise((resolve) => {
        window.setTimeout(resolve, Math.max(0, playsUntil - context.currentTime) * 1000)
      }),
    close: () => void context.close()
  }
}
