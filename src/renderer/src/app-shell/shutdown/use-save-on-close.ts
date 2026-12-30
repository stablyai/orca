import { useEffect, useRef } from 'react'

/** A page can close (Escape, Back) without a blur, or go on to another `subject`; runs what blur would have saved. */
export function useSaveOnClose(save: (() => void) | null, subject?: unknown): void {
  const latest = useRef(save)
  useEffect(() => {
    latest.current = save
  })
  useEffect(() => () => latest.current?.(), [subject])
}
