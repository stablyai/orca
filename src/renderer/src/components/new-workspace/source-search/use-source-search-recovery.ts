import { useCallback, useRef, useState } from 'react'

export function useSourceSearchRecovery(scope: object | null) {
  const [failedScope, setFailedScope] = useState<object | null>(null)
  const [attempt, setAttempt] = useState<{ scope: object; revision: number } | null>(null)
  const revision = attempt?.scope === scope ? (attempt?.revision ?? 0) : 0
  // Only the first search started by Retry may wake WSL, never a background rerun.
  const consumed = useRef<typeof attempt>(null)
  const takeRetry = useCallback(() => {
    if (!attempt || attempt.scope !== scope || consumed.current === attempt) {
      return false
    }
    consumed.current = attempt
    return true
  }, [attempt, scope])
  const setFailed = useCallback((failed: boolean) => setFailedScope(failed ? scope : null), [scope])
  const retry = useCallback(() => {
    if (scope) {
      setFailedScope(null)
      setAttempt((current) => ({
        scope,
        revision: current?.scope === scope ? current.revision + 1 : 1
      }))
    }
  }, [scope])
  return { failed: scope !== null && failedScope === scope, setFailed, revision, retry, takeRetry }
}
