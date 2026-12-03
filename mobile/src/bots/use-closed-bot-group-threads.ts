import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect } from 'react'
import { closedBotGroupThreadsStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'

export function useClosedBotGroupThreads(hostId: string, groupId: string) {
  const key = closedBotGroupThreadsStorageKey(hostId, groupId)
  const load = useCallback(async (): Promise<string[] | null> => {
    try {
      const raw = await AsyncStorage.getItem(key)
      const value: unknown = raw === null ? [] : JSON.parse(raw)
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return null
    }
  }, [key])
  const save = useCallback(
    (value: string[] | null | undefined) =>
      !value?.length
        ? AsyncStorage.removeItem(key)
        : AsyncStorage.setItem(key, JSON.stringify(value)),
    [key]
  )
  const { value, setValue, persist, refresh } = useSerializedStoredState<
    string[] | null | undefined
  >(undefined, load, save)
  useEffect(() => refresh(), [refresh])
  const setClosed = (id: string, closed: boolean) => {
    if (!value) {
      return
    }
    const alreadyClosed = value.includes(id)
    if (closed === alreadyClosed) {
      return
    }
    const next = closed ? [...value, id] : value.filter((item) => item !== id)
    setValue(next)
    persist(next)
  }
  return {
    closedThreads: new Set(value),
    ready: Array.isArray(value),
    loadFailed: value === null,
    retry: () => {
      setValue(undefined)
      refresh()
    },
    setClosed
  }
}
