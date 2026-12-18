import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  getClaudeAccountRosterSyncKey,
  getCodexAccountRosterSyncKey
} from '../accounts/provider-account-sync-key'
import { watchAllHostsLocalRoster } from './watch-all-hosts-local-roster'

/** Keep the local roster scoped to the current settings and refresh generation. */
export function useAllHostsLocalRoster() {
  const [localState, setLocalState] = useState<{
    generation: number
    snapshot: ProviderAccountsSnapshot | null
  } | null>(null)
  const claudeSyncKey = useAppStoreKey('settings', getClaudeAccountRosterSyncKey)
  const codexSyncKey = useAppStoreKey('settings', getCodexAccountRosterSyncKey)
  const [rosterRevision, setRosterRevision] = useState(0)
  const rosterKey = JSON.stringify([claudeSyncKey, codexSyncKey, rosterRevision])
  const [rosterRequest, setRosterRequest] = useState({ key: rosterKey, generation: 0 })
  if (rosterRequest.key !== rosterKey) {
    setRosterRequest({ key: rosterKey, generation: rosterRequest.generation + 1 })
  }
  const localRosterPending =
    rosterRequest.key !== rosterKey || localState?.generation !== rosterRequest.generation
  const localAccounts = localRosterPending ? null : localState.snapshot
  useEffect(
    () =>
      watchAllHostsLocalRoster({
        onSnapshot: (snapshot) => setLocalState({ generation: rosterRequest.generation, snapshot }),
        onUnavailable: () => setLocalState({ generation: rosterRequest.generation, snapshot: null })
      }).close,
    [rosterRequest.generation]
  )
  return {
    localAccounts,
    localRosterPending,
    refreshRoster: () => setRosterRevision((revision) => revision + 1)
  }
}
