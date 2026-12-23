import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

export type BotGroupPreset = { id: string; name: string; botKeys: string[] }

// Per-origin localStorage: a paired web client keeps its own presets.
const KEY = 'orca.botGroupPresets.v1'

export function parseBotGroupPresets(raw: string | null): BotGroupPreset[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(value)) {
      return []
    }
    return value.filter(
      (preset): preset is BotGroupPreset =>
        typeof preset?.id === 'string' &&
        typeof preset.name === 'string' &&
        Array.isArray(preset.botKeys) &&
        preset.botKeys.every((key: unknown) => typeof key === 'string')
    )
  } catch {
    return []
  }
}

let cached: { raw: string | null; presets: BotGroupPreset[] } = { raw: null, presets: [] }
function read(): BotGroupPreset[] {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(KEY)
  } catch {
    // Storage blocked: no presets.
  }
  if (raw !== cached.raw) {
    cached = { raw, presets: parseBotGroupPresets(raw) }
  }
  return cached.presets
}

const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach((listener) => listener())
function changed(event: StorageEvent): void {
  if (!event.key || event.key === KEY) {
    notify()
  }
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('storage', changed)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      window.removeEventListener('storage', changed)
    }
  }
}

const none: BotGroupPreset[] = []
export function useBotGroupPresets(): readonly BotGroupPreset[] {
  return useSyncExternalStore(subscribe, read, () => none)
}

function write(presets: BotGroupPreset[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(presets))
  } catch {
    return false
  }
  notify()
  return true
}

/** A preset needs a name and at least two bots, as a group does. */
export function isBotGroupPresetComplete(name: string, botKeys: readonly string[]): boolean {
  return name.trim() !== '' && botKeys.length >= 2
}

/** Whether a preset with this name and these bots, in any order, already exists. */
export function hasBotGroupPreset(
  presets: readonly BotGroupPreset[],
  name: string,
  botKeys: readonly string[]
): boolean {
  const keys = new Set(botKeys)
  return presets.some(
    (preset) =>
      preset.name === name &&
      preset.botKeys.length === keys.size &&
      preset.botKeys.every((key) => keys.has(key))
  )
}

export function saveBotGroupPreset(name: string, botKeys: string[]): boolean {
  const presets = read()
  if (!isBotGroupPresetComplete(name, botKeys)) {
    return false
  }
  if (hasBotGroupPreset(presets, name, botKeys)) {
    return true
  }
  return write([...presets, { id: createNonSecureContextUuid(), name, botKeys }])
}

export function updateBotGroupPreset(
  id: string,
  change: Partial<Pick<BotGroupPreset, 'name' | 'botKeys'>>
): boolean {
  const presets = read()
  const next = presets.map((preset) => (preset.id === id ? { ...preset, ...change } : preset))
  const changed = next.find((preset) => preset.id === id)
  const others = next.filter((preset) => preset.id !== id)
  if (
    !changed ||
    !isBotGroupPresetComplete(changed.name, changed.botKeys) ||
    hasBotGroupPreset(others, changed.name, changed.botKeys)
  ) {
    return false
  }
  return write(next)
}

export function deleteBotGroupPreset(id: string): boolean {
  return write(read().filter((preset) => preset.id !== id))
}
