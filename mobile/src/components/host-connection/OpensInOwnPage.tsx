import { useEffect, useRef } from 'react'
import { useRouter } from 'expo-router'

/** For a computer whose Orca doesn't match Home's page: its own page may still draw the screen, so the app opens that over Home. */
export function OpensInOwnPage({ open }: { open: () => void }) {
  const router = useRouter()
  const opened = useRef(false)
  useEffect(() => {
    if (!opened.current) {
      opened.current = true
      open()
      router.replace('/')
    }
  }, [open, router])
  return null
}
