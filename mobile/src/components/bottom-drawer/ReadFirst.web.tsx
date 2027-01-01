import { useLayoutEffect, useRef, type RefObject } from 'react'
import { View, type HostInstance } from 'react-native'
import { useRouteShown } from '../../navigation/route-shown'
import { watchSight } from '../../platform/sight.web'
import { ALIKE_TAP_MS, SECOND_TAP_MS } from '../motion/sheet-motion-values'
import type { ReadFirstProps } from './read-first-props'

/** The page's press layer keeps the time: only it knows when a sheet lies over these, or a list moves them. */
export function ReadFirst({ alike = false, inBox = false, ...props }: ReadFirstProps) {
  const ref = useRef<HostInstance>(null)
  const shown = useRouteShown()
  useLayoutEffect(() => {
    const node: unknown = ref.current
    return shown && node instanceof HTMLElement
      ? watchSight(node, { ms: alike ? ALIKE_TAP_MS : SECOND_TAP_MS, inBox })
      : undefined
  }, [shown, alike, inBox])
  return <View {...props} ref={ref} />
}

/** The same for a view that takes its own touches and only at times `asks` something. */
export function useReadFirst(ref: RefObject<HostInstance | null>, asks: string | null): void {
  const shown = useRouteShown()
  useLayoutEffect(() => {
    const node: unknown = ref.current
    return shown && asks !== null && node instanceof HTMLElement ? watchSight(node) : undefined
  }, [shown, ref, asks])
}
