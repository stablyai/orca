import { useLayoutEffect, useRef, useState } from 'react'

export function useNativeChatQuestionAnswerGuard(blocked: boolean, waitsOnFiles: boolean) {
  const latchRef = useRef(false)
  const blockedRef = useRef(blocked)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    latchRef.current = false
  }, [attempt])
  useLayoutEffect(() => {
    blockedRef.current = blocked || waitsOnFiles
  }, [blocked, waitsOnFiles])
  return { latchRef, blockedRef, setAttempt }
}
