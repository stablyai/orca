import { useFocusEffect } from 'expo-router'
import { useCallback, useRef } from 'react'

/** For a choice picked after the press that offered it: a check taken at that press, false once
 *  this screen has blurred (another screen over it, or left) or unmounted. */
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
