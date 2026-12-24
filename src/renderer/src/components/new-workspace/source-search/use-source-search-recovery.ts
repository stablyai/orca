import { useCallback, useState } from 'react'

export function useSourceSearchRecovery(scope: object | null) {
  const [failedScope, setFailedScope] = useState<object | null>(null)
  const [attempt, setAttempt] = useState<{ scope: object; revision: number } | null>(null)
  const revision = attempt?.scope === scope ? (attempt?.revision ?? 0) : 0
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
  return { failed: scope !== null && failedScope === scope, setFailed, revision, retry }
}
