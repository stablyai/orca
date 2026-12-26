import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { failedUserStartDistro } from './wsl-host-stopped-status'

type Surface = { environmentId: string; inView: () => boolean }
const surfaces = new Set<Surface>()

/** `inView`: whether a pane on screen shows this host's Start card whenever it has one. */
export function useWslStartCardInView(environmentId: string | null, inView: () => boolean): void {
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    const surface = { environmentId, inView }
    surfaces.add(surface)
    return () => void surfaces.delete(surface)
  }, [environmentId, inView])
}

/** A pane on screen already says that this host's start failed, so a toast would repeat it. */
export function failedStartCardInView(environmentId: string): boolean {
  return (
    failedUserStartDistro(useAppStore.getState().wslHostStatuses[environmentId]) !== null &&
    [...surfaces].some((surface) => surface.environmentId === environmentId && surface.inView())
  )
}
