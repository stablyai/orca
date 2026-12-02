// The face a bot being made in New bot will wear: picked in the dialog before the bot has an id, and saved
// on it once it is made. Starts as a random face, so the tile shows the face the bot gets.
import { useSyncExternalStore } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import {
  gentDefaultFacesOn,
  randomGentFace,
  setGentBotShape,
  type GentBotShape
} from './gent-bot-faces'

/** null: no New bot picture open (or faces off); 'own': the picture picked in Orca's picker. */
type NewBotFace = GentBotShape | 'own' | null

let pending: NewBotFace = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function set(next: NewBotFace): void {
  pending = next
  listeners.forEach((listener) => listener())
}

export function useGentNewBotFace(): NewBotFace {
  return useSyncExternalStore(subscribe, () => pending)
}

export function startGentNewBotFace(): void {
  set(gentDefaultFacesOn() ? randomGentFace() : null)
}

export function endGentNewBotFace(): void {
  set(null)
}

export function setGentNewBotFace(face: GentBotShape | null): void {
  set(face ?? 'own')
}

/** The made bot keeps the face the dialog showed. */
export function applyGentNewBotFace(bot: BotRef): void {
  if (pending !== null) {
    setGentBotShape(bot, pending === 'own' ? null : pending)
  }
}
