import { useCallback, useState } from 'react'

export type QuiboTaskLayout = 'list' | 'board'

const STORAGE_KEY = 'quibo.tasksLayout'

/** List or board, as last chosen on this device. */
export function useQuiboTaskLayout(): [QuiboTaskLayout, (layout: QuiboTaskLayout) => void] {
  const [layout, setLayout] = useState<QuiboTaskLayout>(() => {
    try {
      return window.localStorage?.getItem(STORAGE_KEY) === 'board' ? 'board' : 'list'
    } catch {
      return 'list'
    }
  })
  const change = useCallback((next: QuiboTaskLayout) => {
    setLayout(next)
    try {
      window.localStorage?.setItem(STORAGE_KEY, next)
    } catch {
      /* kept until the next start */
    }
  }, [])
  return [layout, change]
}
