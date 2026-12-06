import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export type MacTrackpadLiftKind = 'lift' | 'cancel'

const requireNative = createRequire(import.meta.url)
const listeners = new Set<(kind: MacTrackpadLiftKind) => void>()
let installed = false

/** Calls `listener` the moment the fingers leave the trackpad or macOS cancels the scroll (macOS; no-op when the addon is missing). */
export function onMacTrackpadLift(listener: (kind: MacTrackpadLiftKind) => void): () => void {
  install()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function install(): void {
  if (process.platform !== 'darwin' || installed) {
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
      addon.start((kind: unknown) => {
        const normalized: MacTrackpadLiftKind = kind === 'cancel' ? 'cancel' : 'lift'
        for (const listener of listeners) {
          try {
            listener(normalized)
          } catch (error) {
            console.error('[history-swipe] macOS trackpad lift listener failed:', error)
          }
        }
      }) !== true
    ) {
      throw new Error('Could not monitor trackpad scroll phases')
    }
  } catch (error) {
    // Why: swipes still settle on gestureScrollEnd, just later after a flick.
    console.warn('[history-swipe] macOS trackpad lift monitor unavailable:', error)
  }
}
