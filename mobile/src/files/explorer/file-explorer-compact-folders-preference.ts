import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../storage/mirrored-storage-keys'

// Per device, like desktop's setting: one phone can fold package chains while another shows every level.
export const FILE_EXPLORER_COMPACT_FOLDERS_KEY = 'orca:fileExplorerCompactFolders'

let enabled = false
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: boolean): void {
  if (next === enabled) {
    return
  }
  enabled = next
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const loadRevision = revision
  await writeChain
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(FILE_EXPLORER_COMPACT_FOLDERS_KEY)
  } catch {
    return
  }
  // A choice made while reading is newer than what storage held.
  if (revision === loadRevision) {
    publish(raw === 'true')
  }
}

// Read once at load so the first Files screen already uses the saved choice.
void reload()

export function setFileExplorerCompactFolders(next: boolean): void {
  revision += 1
  publish(next)
  writeChain = writeChain
    .then(() => persistMirrored(FILE_EXPLORER_COMPACT_FOLDERS_KEY, String(next)))
    .catch((error: unknown) => console.warn('Compact folders could not be saved', error))
}

// Re-read when the first reader mounts, so a screen opened after Settings shows the saved choice.
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    void reload()
  }
  return () => {
    listeners.delete(listener)
  }
}

const read = (): boolean => enabled

/** Whether this phone shows single-child folder chains as one row. Off until the user turns it on. */
export function useFileExplorerCompactFolders(): boolean {
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null ? saved : shellStorage[FILE_EXPLORER_COMPACT_FOLDERS_KEY] === 'true'
}
