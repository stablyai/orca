import { useCallback, useEffect, useState } from 'react'

const STORAGE_KEY = 'quibo.sidebarCollapsed'

export function useQuiboSidebarCollapsed(): { collapsed: boolean; toggle: () => void } {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggle = useCallback(() => {
    const next = !collapsed
    setCollapsed(next)
    try {
      window.localStorage?.setItem(STORAGE_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [collapsed])
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggle])
  return { collapsed, toggle }
}
