import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { HOLD_QUIT_DURATION_MS } from '../../shared/mac-hold-quit'
import type { HoldQuitWatchEvent } from './hold-quit-gesture'

const requireNative = createRequire(import.meta.url)

// Matches macOS virtual key codes (HIToolbox/Events.h) so non-QWERTY layouts track the physical key.
export const MAC_DOM_CODE_TO_KEYCODE: Readonly<Record<string, number>> = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  IntlBackslash: 10,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Space: 49,
  Backquote: 50,
  IntlYen: 93,
  IntlRo: 94
}

type MacHoldQuitAddon = {
  install: () => boolean
  uninstall: () => void
  startWatch: (keyCode: number, durationMs: number, onEvent: (event: unknown) => void) => unknown
  cancelWatch: (id: number) => void
}

let addonResolved = false
let cachedAddon: MacHoldQuitAddon | null = null

function loadAddon(): MacHoldQuitAddon | null {
  if (addonResolved) {
    return cachedAddon
  }
  addonResolved = true
  try {
    const raw: unknown = requireNative(
      join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
        'orca_hold_quit.node'
      )
    )
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'install' in raw &&
      typeof raw.install === 'function' &&
      'uninstall' in raw &&
      typeof raw.uninstall === 'function' &&
      'startWatch' in raw &&
      typeof raw.startWatch === 'function' &&
      'cancelWatch' in raw &&
      typeof raw.cancelWatch === 'function'
    ) {
      const { install, uninstall, startWatch, cancelWatch } = raw
      cachedAddon = {
        install: () => install() === true,
        uninstall: () => {
          uninstall()
        },
        startWatch: (keyCode, durationMs, onEvent) => startWatch(keyCode, durationMs, onEvent),
        cancelWatch: (id) => {
          cancelWatch(id)
        }
      }
      return cachedAddon
    }
    throw new Error('Missing expected hold-quit native exports')
  } catch (error) {
    // Why: without the native local event monitor we fail closed to the menu fallback instead of guessing.
    console.warn('[hold-quit] macOS hold-quit monitor unavailable:', error)
    return null
  }
}

export function setMacQuitChordMonitorEnabled(enabled: boolean): void {
  if (process.platform !== 'darwin') {
    return
  }
  if (enabled) {
    loadAddon()?.install()
    return
  }
  cachedAddon?.uninstall()
}

function parseStartResult(
  raw: unknown
): { state: 'watching'; id: number } | { state: 'released' } | { state: 'unavailable' } {
  if (typeof raw !== 'object' || raw === null || !('state' in raw)) {
    return { state: 'unavailable' }
  }
  if (raw.state === 'watching' && 'id' in raw && typeof raw.id === 'number') {
    return { state: 'watching', id: raw.id }
  }
  if (raw.state === 'released') {
    return { state: 'released' }
  }
  return { state: 'unavailable' }
}

export function watchMacQuitChord(
  code: string,
  emit: (event: HoldQuitWatchEvent) => void
): () => void {
  if (!Object.hasOwn(MAC_DOM_CODE_TO_KEYCODE, code)) {
    emit('unavailable')
    return () => {}
  }
  const addon = loadAddon()
  if (!addon || !addon.install()) {
    emit('unavailable')
    return () => {}
  }

  let settled = false
  let watchId: number | null = null
  const result = parseStartResult(
    addon.startWatch(MAC_DOM_CODE_TO_KEYCODE[code], HOLD_QUIT_DURATION_MS, (event) => {
      if (settled) {
        return
      }
      settled = true
      if (event === 'held' || event === 'released') {
        emit(event)
      } else {
        emit('unavailable')
      }
    })
  )

  if (result.state === 'watching') {
    watchId = result.id
    emit('watching')
    return () => {
      if (settled) {
        return
      }
      settled = true
      if (watchId !== null) {
        addon.cancelWatch(watchId)
      }
    }
  }

  settled = true
  emit(result.state)
  return () => {}
}
