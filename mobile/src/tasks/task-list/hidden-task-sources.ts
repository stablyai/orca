import { useCallback, useEffect, useState } from 'react'
import { isTaskProvider, type TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { createStoredSetting } from '../../storage/create-stored-setting'

const hiddenTaskSources = createStoredSetting<readonly TaskProvider[]>({
  key: 'orca:hiddenTaskSources',
  decode: (raw) => {
    const stored: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(stored) ? stored.filter(isTaskProvider) : []
  },
  encode: JSON.stringify
})

/** The sources turned off in the filter sheet, kept on this phone. Null until they are read. */
export function useHiddenTaskSources() {
  const [hiddenSources, setHidden] = useState<readonly TaskProvider[] | null>(null)
  useEffect(() => {
    let stale = false
    void hiddenTaskSources.load().then((stored) => {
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
    void hiddenTaskSources.save(next).catch(() => {})
  }, [])
  return { hiddenSources, setHiddenSources }
}
