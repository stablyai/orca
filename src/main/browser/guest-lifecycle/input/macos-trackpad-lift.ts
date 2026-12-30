import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export type MacTrackpadPhase = 'begin' | 'lift' | 'cancel'

const requireNative = createRequire(import.meta.url)
const listeners = new Set<(phase: MacTrackpadPhase) => void>()
let installed = false
let available = false

/** Calls `listener` on macOS trackpad scroll begin/lift/cancel, or returns null when unavailable. */
export function onMacTrackpadPhase(
  listener: (phase: MacTrackpadPhase) => void
): (() => void) | null {
  if (process.platform !== 'darwin') {
    return null
  }
  install()
  if (!available) {
    return null
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function install(): void {
  if (installed) {
    return
  }
  installed = true
  try {
    const addon: unknown = requireNative(
      join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
        'orca_history_swipe.node'
      )
    )
    if (
      typeof addon !== 'object' ||
      addon === null ||
      !('start' in addon) ||
      typeof addon.start !== 'function' ||
      addon.start((phase: unknown) => {
        if (phase !== 'begin' && phase !== 'lift' && phase !== 'cancel') {
          return
        }
        for (const listener of listeners) {
          try {
            listener(phase)
          } catch (error) {
            console.error('[history-swipe] macOS trackpad phase listener failed:', error)
          }
        }
      }) !== true
    ) {
      throw new Error('Could not monitor trackpad scroll phases')
    }
    available = true
  } catch (error) {
    // Why: without native scroll phases we cannot tell trackpad touches from mouse wheels, so swipes stay off.
    console.warn('[history-swipe] macOS trackpad phase monitor unavailable:', error)
  }
}
