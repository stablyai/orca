import { useCallback, useRef } from 'react'

type CombinedDiffDirectScrollInput = {
  endDirectScrollInput: () => void
  hasDirectScrollInput: () => boolean
  markDirectScrollInput: () => void
}

export function useCombinedDiffDirectScrollInput(): CombinedDiffDirectScrollInput {
  const directScrollInputUntilRef = useRef(0)

  const markDirectScrollInput = useCallback((): void => {
    directScrollInputUntilRef.current = window.performance.now() + 250
  }, [])

  const endDirectScrollInput = useCallback((): void => {
    directScrollInputUntilRef.current = 0
  }, [])

  const hasDirectScrollInput = useCallback(
    () => window.performance.now() < directScrollInputUntilRef.current,
    []
  )

  return { endDirectScrollInput, hasDirectScrollInput, markDirectScrollInput }
}
