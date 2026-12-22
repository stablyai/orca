import { useCallback, useRef, useState } from 'react'
import { linearIssueReadFailureMessage } from '../../../../src/shared/secure-storage/integration-credential-errors'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'

/** What went wrong with each read, by key; empty once it succeeds. */
export function useStreamFailures() {
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({})
  const failuresRef = useRef(failures)
  const noteFailure = useCallback((key: string, failure: string) => {
    if ((failuresRef.current[key] ?? '') !== failure) {
      failuresRef.current = { ...failuresRef.current, [key]: failure }
      setFailures(failuresRef.current)
    }
  }, [])
  return { failures, failuresRef, noteFailure }
}

export function streamFailure(provider: TaskProvider, err: unknown): string {
  if (provider === 'linear') {
    return linearIssueReadFailureMessage(err)
  }
  return err instanceof Error
    ? err.message
    : translate('tasks.listErrors.loadTasksFailed', 'Failed to load tasks')
}
