import type { ModSoundLayer, ModSoundPart } from './mod-sound-spec'

const NOISE_SECONDS = 4
const FADE_SECONDS = 2
const DRONE_SWEEP_SECONDS = 16
const MASTER = 0.35
// Under the cues and the person's own music: it plays for hours.
const AMBIENCE = 0.3
// Every noise is brought to one loudness, so a theme's `gain` means the same for each.
const NOISE_RMS = 0.12
// A bell: its strike tone and the partials above it, each fainter.
const BELL: readonly (readonly [ratio: number, level: number])[] = [
  [1, 1],
  [2.76, 0.4],
  [5.4, 0.18]
]
const PLAIN: typeof BELL = [[1, 1]]

type Wave = Extract<ModSoundLayer['source'], { kind: 'noise' }>['wave']

/** Makes a theme's sounds from its numbers with Web Audio; nothing is loaded or recorded. */
export class ModSoundPlayer {
  private readonly context = new AudioContext()
  private readonly output: AudioNode
  private readonly noises = new Map<Wave, AudioBuffer>()
  private room: AudioBuffer | null = null
  private stopAmbience: (() => void) | null = null

  constructor() {
    const master = this.context.createGain()
    master.gain.value = MASTER
    const limiter = this.context.createDynamicsCompressor()
    master.connect(limiter).connect(this.context.destination)
    this.output = master
  }

  /** `across` picks one note of each layer by where a click fell, 0 to 1. */
  cue(part: ModSoundPart, across: number | null = null): void {
    void this.context.resume()
    const bus = this.bus(part.reverb)
    for (const layer of part.layers) {
      this.hit(layer, bus, across === null ? null : pick(layer, across))
    }
  }

  setAmbience(part: ModSoundPart | null): void {
    this.stopAmbience?.()
    this.stopAmbience = part ? this.startAmbience(part) : null
  }

  close(): void {
    this.setAmbience(null)
    void this.context.close()
  }

  private startAmbience(part: ModSoundPart): () => void {
    void this.context.resume()
    const { currentTime } = this.context
    const fade = this.context.createGain()
    fade.gain.setValueAtTime(0, currentTime)
    fade.gain.linearRampToValueAtTime(AMBIENCE, currentTime + FADE_SECONDS)
    fade.connect(this.bus(part.reverb))
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const sources: AudioScheduledSourceNode[] = []
    for (const layer of part.layers) {
      if (layer.scatter === null) {
        sources.push(...this.drone(layer, fade))
        continue
      }
      const rate = layer.scatter
      const next = (): void => {
        const timer = setTimeout(
          () => {
            timers.delete(timer)
            this.hit(layer, fade, layer.step === null ? pick(layer, Math.random()) : null)
            next()
          },
          Math.max(50, (-Math.log(1 - Math.random()) / rate) * 1000)
        )
        timers.add(timer)
      }
      next()
    }
    return () => {
      timers.forEach(clearTimeout)
      const now = this.context.currentTime
      fade.gain.cancelScheduledValues(now)
      fade.gain.setTargetAtTime(0, now, 0.2)
      sources.forEach((source) => source.stop(now + 1.5))
      setTimeout(() => fade.disconnect(), 5000)
    }
  }

  private drone(layer: ModSoundLayer, to: AudioNode): AudioScheduledSourceNode[] {
    const { currentTime } = this.context
    const { input, nodes, filter } = this.shape(layer, to)
    if (filter && layer.filter?.to) {
      const sweep = this.context.createOscillator()
      const depth = this.context.createGain()
      sweep.frequency.value = 1 / DRONE_SWEEP_SECONDS
      depth.gain.value = (layer.filter.to - layer.filter.hz) / 2
      filter.frequency.value = (layer.filter.to + layer.filter.hz) / 2
      sweep.connect(depth).connect(filter.frequency)
      nodes.push(sweep)
    }
    const hertz = layer.source.kind === 'tone' ? layer.source.hertz.filter((hz) => hz > 0) : [0]
    nodes.push(...hertz.flatMap((hz) => this.voices(layer, hz, input, 1 / hertz.length)))
    nodes.forEach((node) => node.start(currentTime))
    return nodes
  }

  /** One sounding of a layer: its notes in order, or only the one at `only`. */
  private hit(layer: ModSoundLayer, to: AudioNode, only: number | null): void {
    const { source } = layer
    const all = source.kind === 'tone' ? source.hertz : [0]
    const notes = only === null ? all : [all[only] ?? 0]
    notes.forEach((hz, index) => {
      if (source.kind === 'tone' && hz === 0) {
        return
      }
      const start = this.context.currentTime + (only === null ? index * (layer.step ?? 0) : 0)
      const end = start + layer.attack + layer.release
      const { input, nodes, filter } = this.shape(layer, to)
      const envelope = this.context.createGain()
      envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(1, start + layer.attack)
      envelope.gain.exponentialRampToValueAtTime(0.001, end)
      envelope.connect(input)
      if (filter && layer.filter?.to) {
        filter.frequency.setValueAtTime(layer.filter.hz, start)
        filter.frequency.exponentialRampToValueAtTime(layer.filter.to, end)
      }
      const together = only === null && !layer.step ? notes.length : 1
      const voices = this.voices(layer, hz, envelope, 1 / together)
      for (const voice of voices) {
        if (voice instanceof OscillatorNode && layer.glide !== 0) {
          const from = voice.frequency.value
          voice.frequency.setValueAtTime(from, start)
          voice.frequency.exponentialRampToValueAtTime(from * 2 ** (layer.glide / 12), end)
        }
      }
      for (const node of [...nodes, ...voices]) {
        node.start(start)
        node.stop(end + 0.05)
      }
    })
  }

  private voices(
    layer: ModSoundLayer,
    hertz: number,
    to: AudioNode,
    share: number
  ): AudioScheduledSourceNode[] {
    const { source } = layer
    if (source.kind === 'noise') {
      const noise = this.context.createBufferSource()
      noise.buffer = this.noise(source.wave)
      noise.loop = true
      noise.connect(to)
      return [noise]
    }
    return (source.wave === 'bell' ? BELL : PLAIN).map(([ratio, level]) => {
      const tone = this.context.createOscillator()
      tone.type = source.wave === 'bell' ? 'sine' : source.wave === 'saw' ? 'sawtooth' : source.wave
      tone.frequency.value = Math.min(20_000, hertz * ratio)
      const gain = this.context.createGain()
      gain.gain.value = level * share
      tone.connect(gain).connect(to)
      return tone
    })
  }

  /** A layer's filter, tremolo, pan and level, ahead of `to`. */
  private shape(
    layer: ModSoundLayer,
    to: AudioNode
  ): { input: AudioNode; nodes: AudioScheduledSourceNode[]; filter: BiquadFilterNode | null } {
    const level = this.context.createGain()
    level.gain.value = layer.gain
    const pan = this.context.createStereoPanner()
    pan.pan.value = layer.pan
    level.connect(pan).connect(to)
    const nodes: AudioScheduledSourceNode[] = []
    if (layer.tremolo) {
      const swell = this.context.createOscillator()
      const depth = this.context.createGain()
      swell.frequency.value = layer.tremolo.hz
      depth.gain.value = (layer.tremolo.depth * layer.gain) / 2
      level.gain.value = layer.gain * (1 - layer.tremolo.depth / 2)
      swell.connect(depth).connect(level.gain)
      nodes.push(swell)
    }
    if (!layer.filter) {
      return { input: level, nodes, filter: null }
    }
    const filter = this.context.createBiquadFilter()
    filter.type = layer.filter.type
    filter.frequency.value = layer.filter.hz
    filter.connect(level)
    return { input: filter, nodes, filter }
  }

  private bus(reverb: number): AudioNode {
    if (reverb === 0) {
      return this.output
    }
    const input = this.context.createGain()
    const wet = this.context.createGain()
    const room = this.context.createConvolver()
    wet.gain.value = reverb
    room.buffer = this.room ??= this.impulse()
    input.connect(this.output)
    input.connect(room).connect(wet).connect(this.output)
    return input
  }

  private impulse(): AudioBuffer {
    const { sampleRate } = this.context
    const buffer = this.context.createBuffer(2, sampleRate * 2, sampleRate)
    for (let channel = 0; channel < 2; channel += 1) {
      const data = buffer.getChannelData(channel)
      for (let index = 0; index < data.length; index += 1) {
        data[index] = (Math.random() * 2 - 1) * (1 - index / data.length) ** 3
      }
    }
    return buffer
  }

  private noise(wave: Wave): AudioBuffer {
    const held = this.noises.get(wave)
    if (held) {
      return held
    }
    const { sampleRate } = this.context
    const buffer = this.context.createBuffer(1, sampleRate * NOISE_SECONDS, sampleRate)
    fillNoise(buffer.getChannelData(0), wave, sampleRate)
    this.noises.set(wave, buffer)
    return buffer
  }
}

function pick(layer: ModSoundLayer, across: number): number {
  const count = layer.source.kind === 'tone' ? layer.source.hertz.length : 1
  return Math.min(count - 1, Math.floor(across * count))
}

function fillNoise(data: Float32Array, wave: Wave, sampleRate: number): void {
  let low = 0
  let mid = 0
  let tick = 0
  for (let index = 0; index < data.length; index += 1) {
    const white = Math.random() * 2 - 1
    if (wave === 'white') {
      data[index] = white * 0.5
    } else if (wave === 'pink') {
      // Two one-pole filters either side of the ear's middle, near enough to -3 dB an octave.
      low = 0.997 * low + white * 0.03
      mid = 0.96 * mid + white * 0.09
      data[index] = (low + mid + white * 0.05) * 1.2
    } else if (wave === 'brown') {
      low = (low + white * 0.02) / 1.02
      data[index] = low * 3.5
    } else {
      tick = Math.random() < 12 / sampleRate ? 1 : tick * 0.995
      data[index] = white * tick
    }
  }
  const rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length)
  for (let index = 0; index < data.length; index += 1) {
    data[index] = Math.max(-1, Math.min(1, ((data[index] ?? 0) * NOISE_RMS) / (rms || 1)))
  }
}
