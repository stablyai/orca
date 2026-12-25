import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect, useState } from 'react'
import { isTaskProvider, type TaskProvider } from '../../../../src/shared/work-items/task-providers'

const HIDDEN_TASK_SOURCES_KEY = 'orca:hiddenTaskSources'

async function loadHiddenTaskSources(): Promise<TaskProvider[]> {
  try {
    const stored: unknown = JSON.parse(
      (await AsyncStorage.getItem(HIDDEN_TASK_SOURCES_KEY)) ?? '[]'
    )
    return Array.isArray(stored) ? stored.filter(isTaskProvider) : []
  } catch {
    return []
  }
}

/** The sources turned off in the filter sheet, kept on this phone. Null until they are read. */
export function useHiddenTaskSources() {
  const [hiddenSources, setHidden] = useState<readonly TaskProvider[] | null>(null)
  useEffect(() => {
    let stale = false
    void loadHiddenTaskSources().then((stored) => {
      if (!stale) {
        setHidden((current) => current ?? stored)
      }
    })
    return () => {
      stale = true
    }
  }, [])
  const setHiddenSources = useCallback((next: readonly TaskProvider[]) => {
    setHidden(next)
    void AsyncStorage.setItem(HIDDEN_TASK_SOURCES_KEY, JSON.stringify(next)).catch(() => {})
  }, [])
  return { hiddenSources, setHiddenSources }
}
