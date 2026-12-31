import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { ALIKE_TAP_MS, SECOND_TAP_MS } from '../motion/sheet-motion-values'
import type { ReadFirstProps } from './read-first-props'

/** Around buttons that answer, send or destroy: a touch counts once they have been up long enough to be read,
 *  so a double tap can't press what came up, or out from under a sheet, where its first half was. */
export function ReadFirst({ alike = false, inBox: _inBox, ...props }: ReadFirstProps) {
  const [read, setRead] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setRead(true), alike ? ALIKE_TAP_MS : SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [alike])
  return <View {...props} pointerEvents={read ? props.pointerEvents : 'none'} />
}
