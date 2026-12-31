import { CancelledError } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'
import { mobileLinearIssueReadFailure } from '../providers/linear/linear-issue-read-failure'
import type { TaskProvider } from '#shared/work-items/task-providers'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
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
    return mobileLinearIssueReadFailure(err)
  }
  const message = err instanceof Error ? err.message : ''
  if (provider === 'github' && classifyGitHubUnavailable(message) === 'server_error') {
    return translate('bots.github.errors.unavailable', 'GitHub did not answer. Try again.')
  }
  return message || translate('tasks.listErrors.loadTasksFailed', 'Failed to load tasks')
}
