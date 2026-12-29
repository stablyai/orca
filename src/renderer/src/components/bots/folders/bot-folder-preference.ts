export const BOT_FOLDER_KEY = 'orca.botSidebarFolders.v1'

export function hasBotFolderPreference(): boolean {
  try {
    return localStorage.getItem(BOT_FOLDER_KEY) !== null
  } catch {
    return false
  }
}

type FolderListener = (previous?: string | null) => void
const listeners = new Map<string, Set<FolderListener>>()
export function notifyBotFolders(previous?: string | null, storageKey = BOT_FOLDER_KEY): void {
  listeners.get(storageKey)?.forEach((fn) => fn(previous))
}
function changed(e: StorageEvent): void {
  for (const storageKey of e.key ? [e.key] : listeners.keys()) {
    notifyBotFolders(e.oldValue, storageKey)
  }
}
export function subscribeBotFolders(
  fn: FolderListener,
  storageKey: string = BOT_FOLDER_KEY
): () => void {
  if (!listeners.size) {
    window.addEventListener('storage', changed)
  }
  const own = listeners.get(storageKey) ?? new Set()
  listeners.set(storageKey, own.add(fn))
  return () => {
    own.delete(fn)
    if (!own.size && listeners.get(storageKey) === own) {
      listeners.delete(storageKey)
    }
    if (!listeners.size) {
      window.removeEventListener('storage', changed)
    }
  }
}
