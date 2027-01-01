import { useEffect, useRef, useState } from 'react'
import type { GestureResponderEvent } from 'react-native'

const QUIET_MS = 600

/** True from a touch on the list until it has been let go, and has stopped scrolling, for a moment. */
export function useListTouched() {
  const [touched, setTouched] = useState(false)
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopWaiting = () => {
    if (quiet.current !== null) {
      clearTimeout(quiet.current)
      quiet.current = null
    }
  }
  const letGo = () => {
    stopWaiting()
    quiet.current = setTimeout(() => {
      quiet.current = null
      setTouched(false)
    }, QUIET_MS)
  }
  useEffect(() => stopWaiting, [])
  return {
    touched,
    touchProps: {
      onTouchStart: () => {
        stopWaiting()
        setTouched(true)
      },
      onTouchEnd: ({ nativeEvent }: GestureResponderEvent) => {
        if (nativeEvent.touches.length === 0) {
          letGo()
        }
      },
      onTouchCancel: letGo
    },
    /** Call as the list scrolls: a fling goes on after the finger has left. */
    keepTouched: () => {
      if (quiet.current !== null) {
        letGo()
      }
    }
  }
}
