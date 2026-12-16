import { useSyncExternalStore } from 'react'

function subscribe(update: () => void): () => void {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

export function useWindowSize(bottom: boolean): number {
  return useSyncExternalStore(subscribe, () => (bottom ? window.innerHeight : window.innerWidth))
}
