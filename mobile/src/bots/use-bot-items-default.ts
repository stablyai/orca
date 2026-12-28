import { useEffect, useState } from 'react'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import {
  persistMirrored,
  readMirroredKeyOrStore,
  subscribeMirroredKey
} from '../storage/mirrored-storage-keys'
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'

const key = 'orca:botItemsNeedsYouOnly'
const load = async () => (await readMirroredKeyOrStore(key).catch(() => null)) !== 'false'
const save = (enabled: boolean) => persistMirrored(key, String(enabled))

export function useBotItemsDefault() {
  const shell = useShellStorage()
  const { value, setValue, refresh, adoptStored, persist } = useSerializedStoredState(
    true,
    load,
    save
  )
  useEffect(() => {
    if (shell !== null) {
      return
    }
    refresh()
    return subscribeMirroredKey(key, (stored) => adoptStored(stored !== 'false'))
  }, [shell, refresh, adoptStored])
  return {
    needsYou: shell === null ? value : shell[key] !== 'false',
    setNeedsYou(enabled: boolean) {
      setValue(enabled)
      persist(enabled)
    }
  }
}

// A drawer can stay mounted while closed. Only the current visit owns a temporary filter.
export function useBotItemsFilter(open: string | object | null) {
  const { needsYou } = useBotItemsDefault()
  const [visit, setVisit] = useState(open)
  const [picked, setPicked] = useState<boolean | null>(null)
  if (visit !== open) {
    setVisit(open)
    setPicked(null)
  }
  return [picked ?? needsYou, setPicked] as const
}
