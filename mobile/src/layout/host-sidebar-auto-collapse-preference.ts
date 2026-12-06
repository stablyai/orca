import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import { persistMirroredReadBack } from '../storage/mirrored-storage-keys'

export const HOST_SIDEBAR_AUTO_COLLAPSE_KEY = 'orca:hostSidebarAutoCollapse'

export function parseHostSidebarAutoCollapse(raw: string | null | undefined): boolean {
  return raw === 'true'
}

let current = false
let confirmed = false
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: boolean): void {
  if (next === current) {
    return
  }
  current = next
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const loadRevision = revision
  await writeChain
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(HOST_SIDEBAR_AUTO_COLLAPSE_KEY)
  } catch {
    return
  }
  // A choice made while reading is newer than what storage held.
  if (revision === loadRevision) {
    const stored = parseHostSidebarAutoCollapse(raw)
    confirmed = stored
    publish(stored)
  }
}

// Read once at load so the layout uses the saved choice on its first wide render.
void reload()

export function setHostSidebarAutoCollapse(enabled: boolean): Promise<void> {
  const writeRevision = ++revision
  publish(enabled)
  const write = writeChain.then(async () => {
    try {
      const stored = await persistMirroredReadBack(HOST_SIDEBAR_AUTO_COLLAPSE_KEY, String(enabled))
      const persisted = parseHostSidebarAutoCollapse(stored)
      confirmed = persisted
      if (revision === writeRevision) {
        publish(persisted)
      }
      if (persisted !== enabled) {
        throw new Error('Host sidebar auto-collapse preference was not persisted')
      }
    } catch (error) {
      if (revision === writeRevision) {
        publish(confirmed)
      }
      throw error
    }
  })
  writeChain = write.catch(() => undefined)
  return write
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

const read = (): boolean => current

/** Whether wide layouts automatically collapse the left workspace sidebar after selecting a workspace or agent tab. */
export function useHostSidebarAutoCollapse(): boolean {
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null
    ? saved
    : parseHostSidebarAutoCollapse(shellStorage[HOST_SIDEBAR_AUTO_COLLAPSE_KEY])
}
