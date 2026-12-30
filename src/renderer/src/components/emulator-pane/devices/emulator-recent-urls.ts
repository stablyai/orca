const STORAGE_KEY = 'orca.emulator.recent-urls'
const MAX_RECENT_URLS = 6

export function readRecentEmulatorUrls(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored.filter((url) => typeof url === 'string').slice(0, MAX_RECENT_URLS)
      : []
  } catch {
    return []
  }
}

export function rememberEmulatorUrl(url: string): void {
  const recent = [url, ...readRecentEmulatorUrls().filter((other) => other !== url)]
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(recent.slice(0, MAX_RECENT_URLS)))
  } catch {
    // Storage can be full or blocked; the link still opened.
  }
}

export function clearRecentEmulatorUrls(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing was stored where storage is blocked.
  }
}
