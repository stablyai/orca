import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useSyncExternalStore } from 'react'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirroredReadBack, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'

const KEY = 'orca:terminalDimDirListingSizes'

// Off by default: agents print sizes without padding, which crowds a phone-width terminal, but the dim is a taste.
let dimmed = false
let revision = 0
let writes: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()
let offMirror: (() => void) | null = null
const noopSubscribe = () => () => {}

function publish(next: boolean): void {
  if (next === dimmed) {
    return
  }
  dimmed = next
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const started = revision
  try {
    const stored = await AsyncStorage.getItem(KEY)
    if (revision === started) {
      publish(stored === 'true')
    }
  } catch {
    // Unreadable storage keeps what is shown.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    offMirror = subscribeMirroredKey(KEY, (stored, source) => {
      // This hook's own writes settle in `save`, where a newer toggle outranks an older one.
      if (source === 'page') {
        revision += 1
        publish(stored === 'true')
      }
    })
    void reload()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      offMirror?.()
      offMirror = null
    }
  }
}

/** Shows the choice at once, then settles on what storage holds, so a failed save switches back. */
function save(next: boolean): void {
  revision += 1
  const mine = revision
  const before = dimmed
  publish(next)
  writes = writes
    .then(() => persistMirroredReadBack(KEY, String(next)))
    .catch(() => AsyncStorage.getItem(KEY))
    .catch(() => String(before))
    .then((stored) => {
      if (revision === mine) {
        publish(stored === 'true')
      }
    })
}

const readDimmed = () => dimmed

export function useTerminalDirListingSizeDim(): {
  readonly dimmed: boolean
  readonly setDimmed: (next: boolean) => void
} {
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(
    shellStorage === null ? subscribe : noopSubscribe,
    readDimmed,
    readDimmed
  )
  const setDimmed = useCallback((next: boolean) => save(next), [])
  return { dimmed: shellStorage === null ? saved : shellStorage[KEY] === 'true', setDimmed }
}
