export const BOT_FOLDER_KEY = 'orca.botSidebarFolders.v1'

export function hasBotFolderPreference(): boolean {
  try {
    return localStorage.getItem(BOT_FOLDER_KEY) !== null
  } catch {
    return false
  }
}

type FolderListener = (previous?: string | null) => void
const listeners = new Set<FolderListener>()
export function notifyBotFolders(previous?: string | null): void {
  listeners.forEach((fn) => fn(previous))
}
function changed(e: StorageEvent): void {
  if (!e.key || e.key === BOT_FOLDER_KEY) {
    notifyBotFolders(e.oldValue)
  }
}
export function subscribeBotFolders(fn: FolderListener): () => void {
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
