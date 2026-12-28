import { CancelledError } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'
import { linearIssueReadFailureMessage } from '../../../../src/shared/secure-storage/integration-credential-errors'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import type { GitLabView } from '../mobile-tasks-view-state-types'

export type StreamFailureScope = {
  provider: TaskProvider
  gitlabView?: GitLabView
  repoKey?: string
  inboxSource?: string
}

/** What went wrong with each read, by key; empty once it succeeds. */
export function useStreamFailures() {
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({})
  const failuresRef = useRef(failures)
  const scopesRef = useRef<Record<string, StreamFailureScope>>({})
  const noteFailure = useCallback((key: string, failure: string, scope?: StreamFailureScope) => {
    if (failure && scope) {
      scopesRef.current[key] = scope
    } else if (!failure) {
      delete scopesRef.current[key]
    }
    if ((failuresRef.current[key] ?? '') !== failure) {
      failuresRef.current = { ...failuresRef.current, [key]: failure }
      setFailures(failuresRef.current)
    }
  }, [])
  const clearMatchingFailures = useCallback(
    (matches: (scope: StreamFailureScope, key: string) => boolean) => {
      let changed = false
      const next = { ...failuresRef.current }
      for (const [key, scope] of Object.entries(scopesRef.current)) {
        if (matches(scope, key)) {
          delete scopesRef.current[key]
          if (next[key]) {
            delete next[key]
            changed = true
          }
        }
      }
      if (changed) {
        failuresRef.current = next
        setFailures(next)
      }
    },
    []
  )
  return { failures, failuresRef, noteFailure, clearMatchingFailures }
}

export function streamFailure(provider: TaskProvider, err: unknown): string {
  // Cancelled because nothing shows that list any more; it is still unread, not failed.
  if (err instanceof CancelledError) {
    return ''
  }
  if (provider === 'linear') {
    return linearIssueReadFailureMessage(err)
  }
  return err instanceof Error
    ? err.message
    : translate('tasks.listErrors.loadTasksFailed', 'Failed to load tasks')
}
