import { useCallback, useEffect, useState } from 'react'

type Announcement = { id: number; message: string }

export function useStatusAnnouncement(): {
  announce: (message: string) => void
  statusRegion: React.JSX.Element
} {
  const [announcement, setAnnouncement] = useState<Announcement | null>(null)
  const announce = useCallback((message: string) => {
    setAnnouncement((current) => ({ id: (current?.id ?? 0) + 1, message }))
  }, [])

  useEffect(() => {
    if (!announcement) {
      return
    }
    const timer = window.setTimeout(() => setAnnouncement(null), 4000)
    return () => window.clearTimeout(timer)
  }, [announcement])

  return {
    announce,
    statusRegion: (
      <span role="status" className="sr-only">
        {announcement && <span key={announcement.id}>{announcement.message}</span>}
      </span>
    )
  }
}
