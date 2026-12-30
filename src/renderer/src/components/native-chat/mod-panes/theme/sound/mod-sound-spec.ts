import { isPlainRecord } from '#shared/validation/plain-record'
import { finite, oneOf } from '#shared/agent-session/mod-panes/tree/mod-pane-tree-props'

const TONES = ['sine', 'triangle', 'square', 'saw', 'bell'] as const
const NOISES = ['white', 'pink', 'brown', 'crackle'] as const
export const MOD_SOUND_CUES = ['send', 'tool', 'compact', 'done', 'ask', 'error', 'click'] as const
export type ModSoundCue = (typeof MOD_SOUND_CUES)[number]

export type ModSoundLayer = {
  source:
    | { kind: 'tone'; wave: (typeof TONES)[number]; hertz: number[] }
    | { kind: 'noise'; wave: (typeof NOISES)[number] }
  /** Seconds from one note to the next; null plays them together. */
  step: number | null
  glide: number
  gain: number
  pan: number
  filter: { type: 'lowpass' | 'highpass' | 'bandpass'; hz: number; to: number | null } | null
  tremolo: { hz: number; depth: number } | null
  attack: number
  release: number
  drone: boolean
  /** Hits a second, at random. */
  scatter: number | null
}
export type ModSoundPart = { layers: ModSoundLayer[]; reverb: number }
export type ModSound = {
  ambience: ModSoundPart | null
  cues: Partial<Record<ModSoundCue, ModSoundPart>>
}

const MAX_LAYERS = 8
const MAX_NOTES = 16
const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** Hertz of a note name or number; 0 is a rest. */
export function modNoteHertz(note: unknown): number | null {
  if (note === 0) {
    return 0
  }
  if (typeof note !== 'string') {
    return finite(note, 20, 10_000)
  }
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(note)
  if (!match) {
    return null
  }
  const [, name = '', accidental, octave] = match
  const semitone = (SEMITONES[name] ?? 0) + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0)
  return 440 * 2 ** ((semitone + (Number(octave) + 1) * 12 - 69) / 12)
}

function readLayer(value: unknown): ModSoundLayer | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const tone = oneOf(value.wave, TONES)
  const noise = oneOf(value.wave, NOISES)
  const hertz = (Array.isArray(value.notes) ? value.notes.slice(0, MAX_NOTES) : []).flatMap(
    (note) => modNoteHertz(note) ?? []
  )
  const source = tone
    ? hertz.length > 0
      ? { kind: 'tone' as const, wave: tone, hertz }
      : null
    : noise && { kind: 'noise' as const, wave: noise }
  if (!source) {
    return null
  }
  const filter = isPlainRecord(value.filter) ? value.filter : {}
  const filterType = oneOf(filter.type, ['lowpass', 'highpass', 'bandpass'] as const)
  const filterHz = finite(filter.hz, 20, 10_000)
  const tremolo = isPlainRecord(value.tremolo) ? value.tremolo : {}
  const tremoloHz = finite(tremolo.hz, 0.05, 30)
  return {
    source,
    step: finite(value.step, 0, 2),
    glide: finite(value.glide, -24, 24) ?? 0,
    gain: finite(value.gain, 0, 1) ?? 0.5,
    pan: finite(value.pan, -1, 1) ?? 0,
    filter:
      filterType && filterHz !== null
        ? { type: filterType, hz: filterHz, to: finite(filter.to, 20, 10_000) }
        : null,
    tremolo:
      tremoloHz === null ? null : { hz: tremoloHz, depth: finite(tremolo.depth, 0, 1) ?? 0.5 },
    attack: finite(value.attack, 0.002, 2) ?? 0.005,
    release: finite(value.release, 0.01, 4) ?? 0.4,
    drone: value.drone === true,
    scatter: finite(value.scatter, 0.02, 10)
  }
}

function readPart(value: unknown): ModSoundPart | null {
  if (!isPlainRecord(value) || !Array.isArray(value.layers)) {
    return null
  }
  const layers = value.layers.slice(0, MAX_LAYERS).flatMap((layer) => readLayer(layer) ?? [])
  return layers.length === 0 ? null : { layers, reverb: finite(value.reverb, 0, 1) ?? 0 }
}

/** A theme's `sound`: numbers only, each held to the range Claude Code allows. */
export function readModSound(value: unknown): ModSound | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const given = isPlainRecord(value.cues) ? value.cues : {}
  const cues: ModSound['cues'] = {}
  for (const name of MOD_SOUND_CUES) {
    const part = readPart(given[name])
    if (part) {
      cues[name] = part
    }
  }
  const ambience = readPart(value.ambience)
  return ambience || Object.keys(cues).length > 0 ? { ambience, cues } : null
}
