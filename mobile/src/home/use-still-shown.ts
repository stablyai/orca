import { useFocusEffect } from 'expo-router'
import { useCallback, useRef } from 'react'

/** For an open the host answers late: a check taken at the tap that turns false once this screen
 *  blurs (another screen over it, or left) or unmounts, as the computer screen's list drops one. */
export function useStillShown(): () => () => boolean {
  const blurs = useRef(0)
  useFocusEffect(
    useCallback(
      () => () => {
        blurs.current += 1
      },
      []
    )
  )
  return useCallback(() => {
    const seen = blurs.current
    return () => blurs.current === seen
  }, [])
}
