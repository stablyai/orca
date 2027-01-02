import { useEffect, useState } from 'react'
import { View, type ViewProps } from 'react-native'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'

/** Around buttons that answer, send or destroy: a touch counts once they have been up long enough to be read,
 *  so a double tap can't press what came up, or out from under a sheet, where its first half was. */
export function ReadFirst(props: ViewProps) {
  const [read, setRead] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setRead(true), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [])
  return <View {...props} pointerEvents={read ? props.pointerEvents : 'none'} />
}
