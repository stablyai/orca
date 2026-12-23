import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

// Where the sidebar kept its state before it followed Orca's own.
const LEGACY_STORAGE_KEY = 'quibo.sidebarCollapsed'

function legacyCollapsed(): boolean {
  try {
    return window.localStorage?.getItem(LEGACY_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/** Orca's left sidebar state, so its shortcut, menu item and saved value drive this one too. */
export function useQuiboSidebarCollapsed(): { collapsed: boolean; toggle: () => void } {
  const open = useAppStoreKey('sidebarOpen')
  const ready = useAppStoreKey('persistedUIReady')
  useEffect(() => {
    // Orca's saved state loads first, or it would replace this one.
    if (!ready) {
      return
    }
    if (legacyCollapsed()) {
      appStoreActions.setSidebarOpen(false)
    }
    try {
      window.localStorage?.removeItem(LEGACY_STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }, [ready])
  return { collapsed: !open, toggle: appStoreActions.toggleSidebar }
}
