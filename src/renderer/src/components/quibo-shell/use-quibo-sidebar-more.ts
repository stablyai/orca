import { useCallback, useState } from 'react'

const STORAGE_KEY = 'quibo.sidebarMoreOpen'

/** Whether the sidebar's More group is open; closed until the user opens it. */
export function useQuiboSidebarMore(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const change = useCallback((next: boolean) => {
    setOpen(next)
    try {
      window.localStorage?.setItem(STORAGE_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [])
  return [open, change]
}
