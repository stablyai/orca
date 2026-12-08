import { useCallback, useEffect, useReducer, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState,
  watchProviderAccounts
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { updateProviderAccountsFromSnapshot } from './accounts-pane-provider-snapshot'

export function useAccountsPaneRoster(scopeEnvironmentId: string | null) {
  const [rosterRevision, reloadRoster] = useReducer((revision: number) => revision + 1, 0)
  const [ownerCodexAccounts, setCodexAccounts] =
    useState<CodexRateLimitAccountsState>(emptyCodexAccountsState)
  const [codexAccountsLoaded, setCodexAccountsLoaded] = useState(false)
  const [ownerClaudeAccounts, setClaudeAccounts] =
    useState<ClaudeRateLimitAccountsState>(emptyClaudeAccountsState)
  const [claudeAccountsLoaded, setClaudeAccountsLoaded] = useState(false)
  // Keep a roster hidden until its snapshot belongs to the selected Settings owner.
  const [claudeRosterOwnerId, setClaudeRosterOwnerId] = useState<string | null>(scopeEnvironmentId)
  const setClaudeAccountsForCurrentOwner = useCallback<typeof setClaudeAccounts>(
    (next) => {
      const rosterMatchesOwner = claudeRosterOwnerId === scopeEnvironmentId
      setClaudeAccounts((current) => {
        const currentForOwner = rosterMatchesOwner ? current : emptyClaudeAccountsState()
        return typeof next === 'function' ? next(currentForOwner) : next
      })
      if (!rosterMatchesOwner) {
        setClaudeAccountsLoaded(false)
      }
      setClaudeRosterOwnerId(scopeEnvironmentId)
    },
    [claudeRosterOwnerId, scopeEnvironmentId]
  )
  // A remote host's usage comes only from its own stream; this desktop's polls describe other logins.
  const [ownerUsage, setOwnerUsage] = useState<{
    environmentId: string
    rateLimits: RateLimitState | null
  } | null>(null)

  useEffect(() => {
    const owner: RuntimeClientTarget = scopeEnvironmentId
      ? { kind: 'environment', environmentId: scopeEnvironmentId }
      : { kind: 'local' }
    // Keep remote watchers open for streamed usage after the initial snapshot; local watchers resolve once.
    const watcher = watchProviderAccounts(owner, {
      onSnapshot: (snapshot) => {
        // Failed-provider rosters are substituted empty data; retain prior state and keep the loaded gate shut.
        updateProviderAccountsFromSnapshot(snapshot, [
          setClaudeAccounts,
          setClaudeAccountsLoaded,
          setCodexAccounts,
          setCodexAccountsLoaded
        ])
        if (!snapshot.failedProviders?.includes('claude')) {
          setClaudeRosterOwnerId(scopeEnvironmentId)
        }
        if (scopeEnvironmentId) {
          setOwnerUsage({ environmentId: scopeEnvironmentId, rateLimits: snapshot.rateLimits })
        }
      },
      onClosedAfterSnapshot: () => setOwnerUsage(null),
      onError: (error) => {
        toast.error(
          translate(
            'auto.components.settings.AccountsPane.loadAccountsFailed',
            'Could not load provider accounts.'
          ),
          { description: String((error as Error)?.message ?? error) }
        )
      }
    })
    return () => {
      watcher.close()
    }
  }, [scopeEnvironmentId, rosterRevision])

  const claudeRosterMatchesOwner = claudeRosterOwnerId === scopeEnvironmentId

  return {
    ownerCodexAccounts,
    setCodexAccounts,
    codexAccountsLoaded,
    setCodexAccountsLoaded,
    ownerClaudeAccounts: claudeRosterMatchesOwner
      ? ownerClaudeAccounts
      : emptyClaudeAccountsState(),
    setClaudeAccounts: setClaudeAccountsForCurrentOwner,
    claudeAccountsLoaded: claudeRosterMatchesOwner && claudeAccountsLoaded,
    ownerUsage,
    reloadRoster
  }
}
