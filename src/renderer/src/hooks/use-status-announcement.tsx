import { useCallback, useEffect, useState } from 'react'

type Announcement = { id: number; message: string }

export function useStatusAnnouncement(
  durationMs = 4000,
  className = 'sr-only',
  statusRef?: React.Ref<HTMLSpanElement>
): {
  announce: (message: string) => void
  statusRegion: React.JSX.Element
  message: string | undefined
  clear: () => void
} {
  const [announcement, setAnnouncement] = useState<Announcement | null>(null)
  const clear = useCallback(() => setAnnouncement(null), [])
  const announce = useCallback((message: string) => {
    setAnnouncement((current) => ({ id: (current?.id ?? 0) + 1, message }))
  }, [])

  useEffect(() => {
    if (!announcement) {
      return
    }
    const timer = window.setTimeout(() => setAnnouncement(null), durationMs)
    return () => window.clearTimeout(timer)
  }, [announcement, durationMs])

  return {
    announce,
    message: announcement?.message,
    clear,
    statusRegion: (
      <span
        ref={statusRef}
        role="status"
        aria-live="polite"
        className={announcement ? className : 'sr-only'}
      >
        {announcement && <span key={announcement.id}>{announcement.message}</span>}
      </span>
    )
  }
}
