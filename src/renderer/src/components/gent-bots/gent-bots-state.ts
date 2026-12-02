import { useSyncExternalStore } from 'react'

// Gent-only screen state, kept out of the upstream store: the bot on screen and the lead bot, by
// botSidebarEntryKey, saved per window profile so the screen reopens where it was left.
const SELECTED_KEY = 'gent.bots.selected'
const LEAD_KEY = 'gent.bots.lead'

function readSaved(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function save(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  } catch {
    // A full or blocked storage only loses the choice on the next launch.
  }
}

let selected = readSaved(SELECTED_KEY)
let lead = readSaved(LEAD_KEY)
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emit(): void {
  listeners.forEach((listener) => listener())
}

export function useGentSelectedBotKey(): string | null {
  return useSyncExternalStore(subscribe, () => selected)
}

export function selectGentBot(key: string): void {
  if (selected !== key) {
    selected = key
    save(SELECTED_KEY, key)
    emit()
  }
}

export function useGentLeadBotKey(): string | null {
  return useSyncExternalStore(subscribe, () => lead)
}

export function setGentLeadBot(key: string): void {
  if (lead !== key) {
    lead = key
    save(LEAD_KEY, key)
    emit()
  }
}
