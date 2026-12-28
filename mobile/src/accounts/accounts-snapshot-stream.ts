import * as z from 'zod'
import { queryOptions, skipToken, type QueryClient } from '@tanstack/react-query'
import {
  AccountIdSchema,
  AccountProviderRateLimitsSchema,
  AccountsSnapshotSchema,
  TimestampSchema,
  decodeAccountsSnapshot
} from './accounts-snapshot'
import {
  applyAccountUsageUpdates,
  readAccountsRosterRevision
} from '../../../src/shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { AccountsSnapshot } from './accounts-snapshot'
import { hostQueryKey, type HostQueryKey } from '../query/host-query-key'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const AccountUsageDeltaSchema = z.object({
  rosterRevision: TimestampSchema,
  updates: z.array(
    z
      .object({
        provider: z.enum(['claude', 'codex']),
        accountId: AccountIdSchema.nullable(),
        rateLimits: AccountProviderRateLimitsSchema,
        isFetching: z.boolean()
      })
      .refine((update) => update.provider === update.rateLimits.provider)
  )
})

/** Usage and rate limits are live facts: a stored snapshot keeps the accounts and drops every number. */
export function withoutAccountUsage(snapshot: AccountsSnapshot | null): AccountsSnapshot | null {
  if (!snapshot) {
    return null
  }
  const { claudeTarget, codexTarget, antigravityTarget } = snapshot.rateLimits
  return {
    ...snapshot,
    rateLimits: {
      claude: null,
      codex: null,
      claudeTarget,
      codexTarget,
      antigravityTarget,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
}

/** A host's last `accounts.subscribe` snapshot; null when the desktop sent one this phone can't read. */
export const accountsSnapshotFamily: PersistedHostFamily<AccountsSnapshot | null> = {
  family: 'accounts.snapshot',
  persist: {
    version: 1,
    dataSchema: AccountsSnapshotSchema.nullable(),
    strip: withoutAccountUsage
  }
}

// Host-wide, read on the desktop itself; kept free of the host list's module, which the Accounts page doesn't load.
export const accountsSnapshotKey = (hostId: string) =>
  hostQueryKey(hostId, accountsSnapshotFamily.family, { exec: 'local' }, {})

const accountsSnapshotGenerations = new Map<string, number>()

export function startAccountsSnapshotRead(hostId: string): number {
  const generation = (accountsSnapshotGenerations.get(hostId) ?? 0) + 1
  accountsSnapshotGenerations.set(hostId, generation)
  return generation
}

export function getAccountsSnapshotGeneration(hostId: string): number {
  return accountsSnapshotGenerations.get(hostId) ?? 0
}

export function setAccountsSnapshot(
  queryClient: Pick<QueryClient, 'setQueryData'>,
  hostId: string,
  snapshot: AccountsSnapshot | null
): void {
  startAccountsSnapshotRead(hostId)
  queryClient.setQueryData(accountsSnapshotKey(hostId), snapshot)
}

/** Kept by the accounts stream or an `accounts.list` read, never fetched. */
export const accountsSnapshotOptions = (hostId: string) =>
  queryOptions<AccountsSnapshot | null, Error, AccountsSnapshot | null, HostQueryKey>({
    queryKey: accountsSnapshotKey(hostId),
    queryFn: skipToken,
    gcTime: Infinity,
    meta: { streamBacked: true, persist: accountsSnapshotFamily.persist }
  })

/** The desktop's `accounts.subscribe` stream, decoded: rate-limit polls and account switches as they happen. */
export function subscribeAccountsSnapshots(
  client: RpcClient,
  handlers: {
    onSnapshot: (snapshot: AccountsSnapshot) => void
    onInvalidSnapshot: () => void
    onStreamError: () => void
  }
): () => void {
  let snapshot: AccountsSnapshot | null = null
  let rosterRevision: number | undefined
  return client.subscribe('accounts.subscribe', null, (payload) => {
    if (!payload || typeof payload !== 'object' || !('type' in payload)) {
      return
    }
    if (payload.type === 'error') {
      snapshot = null
      handlers.onStreamError()
      return
    }
    if (payload.type === 'usageDelta') {
      const delta = AccountUsageDeltaSchema.safeParse(payload)
      if (!snapshot || !delta.success || delta.data.rosterRevision !== rosterRevision) {
        snapshot = null
        handlers.onInvalidSnapshot()
        return
      }
      snapshot = {
        ...snapshot,
        rateLimits: applyAccountUsageUpdates(snapshot.rateLimits, delta.data.updates)
      }
      handlers.onSnapshot(snapshot)
      return
    }
    if (payload.type !== 'ready' && payload.type !== 'snapshot') {
      return
    }
    try {
      snapshot = decodeAccountsSnapshot('snapshot' in payload ? payload.snapshot : undefined)
    } catch {
      snapshot = null
      handlers.onInvalidSnapshot()
      return
    }
    rosterRevision = readAccountsRosterRevision(payload)
    handlers.onSnapshot(snapshot)
  })
}
