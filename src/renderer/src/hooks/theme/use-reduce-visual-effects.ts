import { useEffect } from 'react'
import { readMediaQuery, useMediaQuery } from '../use-media-query'

const REDUCED_TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)'

export function readPrefersReducedTransparency(): boolean {
  return readMediaQuery(REDUCED_TRANSPARENCY_QUERY)
}

export function useReduceVisualEffects(
  enabled: boolean | undefined,
  lowResourceMode = false
): boolean {
  const reduce = useMediaQuery(REDUCED_TRANSPARENCY_QUERY) || enabled === true || lowResourceMode

  useEffect(() => {
    const root = document.documentElement
    root.toggleAttribute('data-reduce-effects', reduce)
    root.toggleAttribute('data-low-resource', lowResourceMode)
  }, [reduce, lowResourceMode])

  return reduce
}
