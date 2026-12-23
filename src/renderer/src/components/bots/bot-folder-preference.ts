export const BOT_FOLDER_KEY = 'orca.botSidebarFolders.v1'

export function hasBotFolderPreference(): boolean {
  try {
    return localStorage.getItem(BOT_FOLDER_KEY) !== null
  } catch {
    return false
  }
}

const listeners = new Set<() => void>()
export function notifyBotFolders(): void {
  listeners.forEach((fn) => fn())
}
function changed(e: StorageEvent): void {
  if (!e.key || e.key === BOT_FOLDER_KEY) {
    notifyBotFolders()
  }
}
export function subscribeBotFolders(fn: () => void): () => void {
  listeners.add(fn)
  if (listeners.size === 1) {
    window.addEventListener('storage', changed)
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) {
      window.removeEventListener('storage', changed)
    }
  }
}
