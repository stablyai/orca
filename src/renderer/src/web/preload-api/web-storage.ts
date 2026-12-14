export const SETTINGS_STORAGE_KEY = 'orca.web.settings.v1'

export const UI_STORAGE_KEY = 'orca.web.ui.v1'

export const SESSION_STORAGE_KEY = 'orca.web.workspaceSession.v1'

export const ONBOARDING_STORAGE_KEY = 'orca.web.onboarding.v1'

export const GITHUB_CACHE_STORAGE_KEY = 'orca.web.githubCache.v1'

export const KEYBINDINGS_STORAGE_KEY = 'orca.web.keybindings.v1'

export const SEARCH_DEFAULTS_STORAGE_KEY = 'orca.web.searchKeybindingSeed.v1'

export const NON_MAC_SEARCH_DEFAULTS_STORAGE_KEY = 'orca.web.nonMacSearchKeybindingSeed.v1'

export function getBrowserPlatform(): NodeJS.Platform {
  if (navigator.userAgent.includes('Windows')) {
    return 'win32'
  }
  if (navigator.userAgent.includes('Linux')) {
    return 'linux'
  }
  return 'darwin'
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = window.localStorage.getItem(key)
  if (!raw) {
    return cloneJson(fallback)
  }
  try {
    return { ...cloneJson(fallback), ...JSON.parse(raw) } as T
  } catch {
    return cloneJson(fallback)
  }
}

const storageWriteListeners = new Map<string, Set<() => void>>()

export function subscribeWebStorageKey(key: string, listener: () => void): () => void {
  const listeners = storageWriteListeners.get(key) ?? new Set<() => void>()
  listeners.add(listener)
  storageWriteListeners.set(key, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      storageWriteListeners.delete(key)
    }
  }
}

export function writeJson<T>(key: string, value: T): void {
  window.localStorage.setItem(key, JSON.stringify(value))
  const listeners = storageWriteListeners.get(key)
  if (listeners) {
    for (const listener of listeners) {
      listener()
    }
  }
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function noopUnsubscribe(): void {}
