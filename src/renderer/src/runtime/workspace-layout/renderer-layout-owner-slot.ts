// Holds the lazily-loaded switch-on renderer layout bundle so switch-off runs never fetch or parse it.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { registerLayoutOwnerPreloader } from '../../../../shared/workspace-layout/layout-owner-preload-hooks'
import type { RendererLayoutOwnerBundle } from './renderer-layout-owner-bundle'

let loaded: RendererLayoutOwnerBundle | null = null
let loading: Promise<RendererLayoutOwnerBundle> | null = null

export function preloadRendererLayoutOwner(): Promise<RendererLayoutOwnerBundle> {
  if (loaded) {
    return Promise.resolve(loaded)
  }
  loading ??= import('./renderer-layout-owner-bundle').then(
    (mod) => {
      loaded = mod.RENDERER_LAYOUT_OWNER_BUNDLE
      return loaded
    },
    (error) => {
      loading = null
      throw error
    }
  )
  return loading
}

export function preloadRendererLayoutOwnerIfEnabled(): Promise<RendererLayoutOwnerBundle | null> {
  return ORCA_LAYOUT_OWNER_IS_MAIN ? preloadRendererLayoutOwner() : Promise.resolve(null)
}

export function loadedRendererLayoutOwner(): RendererLayoutOwnerBundle | null {
  return loaded
}

export function requireRendererLayoutOwner(): RendererLayoutOwnerBundle {
  if (!loaded) {
    throw new Error(
      '[layout-owner] Renderer layout-owner bundle was accessed before preloadRendererLayoutOwner() settled.'
    )
  }
  return loaded
}

export function ensureRendererLayoutOwner(): Promise<RendererLayoutOwnerBundle> {
  return loaded ? Promise.resolve(loaded) : preloadRendererLayoutOwner()
}

registerLayoutOwnerPreloader(preloadRendererLayoutOwnerIfEnabled)
