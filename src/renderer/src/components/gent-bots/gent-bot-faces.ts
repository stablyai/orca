// Which shape each bot wears in Gent, kept in this window profile rather than on the bot: a bot's host may run a
// stock Orca that only takes its own pictures. A bot nobody chose for gets one from its id; 'own' keeps its picture.
// Every picture of the bot in this window shows it; the bot's own picture setting and the phone keep the picture.
import { useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  BOT_SHAPE_IDS,
  GENT_SHAPE_COLORS,
  GENT_SHAPE_IDS,
  botShapeStill,
  type BotShapeId
} from './gent-bot-shapes'

export type GentBotShape = { shape: BotShapeId; color: string }

const FACES_KEY = 'gent.bots.faces'

function isShapeId(value: unknown): value is BotShapeId {
  return BOT_SHAPE_IDS.some((id) => id === value)
}

type SavedFace = GentBotShape | 'own'

function readFaces(): ReadonlyMap<string, SavedFace> {
  const faces = new Map<string, SavedFace>()
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(FACES_KEY) ?? '{}')
    if (saved && typeof saved === 'object') {
      for (const [key, face] of Object.entries(saved)) {
        if (face === 'own') {
          faces.set(key, face)
        } else if (face && typeof face === 'object' && 'shape' in face && 'color' in face) {
          const { shape, color } = face
          if (isShapeId(shape) && typeof color === 'string') {
            faces.set(key, { shape, color })
          }
        }
      }
    }
  } catch {
    // Broken storage shows every bot's own picture.
  }
  return faces
}

let faces = readFaces()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A shape for the bot, or null to show its own picture instead. */
export function setGentBotShape(bot: BotRef, face: GentBotShape | null): void {
  const next = new Map(faces)
  next.set(botRefKey(bot), face ?? 'own')
  faces = next
  try {
    window.localStorage.setItem(FACES_KEY, JSON.stringify(Object.fromEntries(next)))
  } catch {
    // A full storage keeps the shape until the window reloads.
  }
  listeners.forEach((listener) => listener())
}

// Only the first 9 swatches: the grey and white ones read as an unset face.
const DEFAULT_COLORS = GENT_SHAPE_COLORS.slice(0, 9)
// useSyncExternalStore needs the same object back on every read.
const defaults = new Map<string, GentBotShape>()

function defaultFace(key: string): GentBotShape | null {
  if (GENT_SHAPE_IDS.length === 0) {
    return null
  }
  let face = defaults.get(key)
  if (!face) {
    // FNV-1a, so a bot keeps the same face across launches and renames.
    let hash = 0x811c9dc5
    for (let i = 0; i < key.length; i++) {
      hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193) >>> 0
    }
    face = {
      shape: GENT_SHAPE_IDS[hash % GENT_SHAPE_IDS.length],
      color: DEFAULT_COLORS[Math.floor(hash / GENT_SHAPE_IDS.length) % DEFAULT_COLORS.length]
    }
    defaults.set(key, face)
  }
  return face
}

// Off until Gent's app shell mounts, so Orca's component tests still see each bot's own picture.
let defaultsOn = false

export function turnOnGentDefaultFaces(): void {
  if (!defaultsOn) {
    defaultsOn = true
    listeners.forEach((listener) => listener())
  }
}

/** Whether Gent's faces are on: off in Orca's own component tests, where bots keep their pictures. */
export function gentDefaultFacesOn(): boolean {
  return defaultsOn
}

/** A face for a bot that has no id yet (one being made), from the same shapes and colours as a default. */
export function randomGentFace(): GentBotShape | null {
  if (GENT_SHAPE_IDS.length === 0) {
    return null
  }
  const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]
  return { shape: pick(GENT_SHAPE_IDS), color: pick(DEFAULT_COLORS) }
}

function faceFor(key: string): GentBotShape | null {
  const saved = faces.get(key)
  if (saved === 'own') {
    return null
  }
  return saved ?? (defaultsOn ? defaultFace(key) : null)
}

export function useGentBotShape(bot: BotRef | null): GentBotShape | null {
  const key = bot ? botRefKey(bot) : null
  return useSyncExternalStore(subscribe, () => (key === null ? null : faceFor(key)))
}

/** The bot's shape at rest stands in for its own picture; no bot, or one set to 'own', keeps its look. */
export function useGentBotLook<T extends { src: string | null }>(
  bot: BotRef | null,
  look: T
): T & { gentShape: GentBotShape | null } {
  const gentShape = useGentBotShape(bot)
  return gentShape
    ? { ...look, src: botShapeStill(gentShape.shape, gentShape.color), outfit: null, gentShape }
    : { ...look, gentShape }
}
