import { useLayoutEffect, useRef } from 'react'
import { View, type HostInstance, type ViewProps } from 'react-native'
import { watchSight } from '../../platform/sight.web'

/** The page's press layer keeps the time: only it knows when a sheet lies over these. */
export function ReadFirst(props: ViewProps) {
  const ref = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const node: unknown = ref.current
    return node instanceof HTMLElement ? watchSight(node) : undefined
  }, [])
  return <View {...props} ref={ref} />
}
