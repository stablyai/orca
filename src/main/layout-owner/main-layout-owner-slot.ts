// Holds the lazily-loaded switch-on main layout bundle so switch-off runs never require or parse it.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { registerLayoutOwnerPreloader } from '../../shared/workspace-layout/layout-owner-preload-hooks'
import type { MainLayoutOwnerBundle } from './main-layout-owner-bundle'

let loaded: MainLayoutOwnerBundle | null = null
let loading: Promise<MainLayoutOwnerBundle> | null = null

/** Preload the switch-on layout bundle and layout RPC methods before first use. */
export function preloadMainLayoutOwner(): Promise<MainLayoutOwnerBundle> {
  if (loaded) {
    return Promise.resolve(loaded)
  }
  loading ??= Promise.all([
    import('./main-layout-owner-bundle'),
    import('../runtime/rpc/methods/workspace-layout/workspace-layout'),
    import('../runtime/session-tabs/layout/main-layout-session-tab-move').then((m) =>
      m.preloadOldClientTabMoveHelpers()
    )
  ]).then(
    ([mod]) => {
      loaded = mod.MAIN_LAYOUT_OWNER_BUNDLE
      return loaded
    },
    (error) => {
      loading = null
      throw error
    }
  )
  return loading
}

export function preloadMainLayoutOwnerIfEnabled(): Promise<MainLayoutOwnerBundle | null> {
  return ORCA_LAYOUT_OWNER_IS_MAIN ? preloadMainLayoutOwner() : Promise.resolve(null)
}

export function loadedMainLayoutOwner(): MainLayoutOwnerBundle | null {
  return loaded
}

export function requireMainLayoutOwner(): MainLayoutOwnerBundle {
  if (!loaded) {
    throw new Error(
      '[layout-owner] Main layout-owner bundle was accessed before preloadMainLayoutOwner() settled.'
    )
  }
  return loaded
}

export function ensureMainLayoutOwner(): Promise<MainLayoutOwnerBundle> {
  return loaded ? Promise.resolve(loaded) : preloadMainLayoutOwner()
}

registerLayoutOwnerPreloader(preloadMainLayoutOwnerIfEnabled)
