import { createContext, useContext } from 'react'

/** True inside inverted surfaces (such as default tooltips) that paint text-background on bg-foreground. */
export const InvertedSurfaceContext = createContext(false)

export function useInvertedSurface(): boolean {
  return useContext(InvertedSurfaceContext)
}
