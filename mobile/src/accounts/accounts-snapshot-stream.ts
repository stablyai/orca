import { queryOptions, skipToken } from '@tanstack/react-query'
import { AccountsSnapshotSchema, decodeAccountsSnapshot } from './accounts-snapshot'
import type { AccountsSnapshot } from './accounts-snapshot'
import { hostQueryKey, type HostQueryKey } from '../query/host-query-key'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** Usage and rate limits are live facts: a stored snapshot keeps the accounts and drops every number. */
export function withoutAccountUsage(snapshot: AccountsSnapshot | null): AccountsSnapshot | null {
  if (!snapshot) {
    return null
  }
  const { claudeTarget, codexTarget } = snapshot.rateLimits
  return {
    ...snapshot,
    rateLimits: {
      claude: null,
      codex: null,
      claudeTarget,
      codexTarget,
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

/** Kept by the accounts stream or an `accounts.list` read, never fetched. */
export const accountsSnapshotOptions = (hostId: string) =>
  queryOptions<AccountsSnapshot | null, Error, AccountsSnapshot | null, HostQueryKey>({
    queryKey: accountsSnapshotKey(hostId),
    queryFn: skipToken,
    gcTime: Infinity,
    meta: { streamBacked: true, persist: accountsSnapshotFamily.persist }
  })

// Open, unbroken accounts streams per client. A screen that must not open a second one (each subscribe makes the
// desktop check usage again) asks here instead of guessing from the navigation stack.
const openStreams = new WeakMap<Pick<RpcClient, 'subscribe'>, number>()

/** True while some screen holds a working `accounts.subscribe` stream on this client. */
export function holdsAccountsStream(client: Pick<RpcClient, 'subscribe'>): boolean {
  return (openStreams.get(client) ?? 0) > 0
}

/** The desktop's `accounts.subscribe` stream, decoded: rate-limit polls and account switches as they happen. */
export function subscribeAccountsSnapshots(
  client: Pick<RpcClient, 'subscribe'>,
  handlers: {
    onSnapshot: (snapshot: AccountsSnapshot) => void
    onInvalidSnapshot: () => void
    onStreamError: () => void
  }
): () => void {
  let counted = true
  openStreams.set(client, (openStreams.get(client) ?? 0) + 1)
  // A stream that errored or was closed no longer feeds anyone, so it stops counting.
  const release = () => {
    if (counted) {
      counted = false
      openStreams.set(client, Math.max(0, (openStreams.get(client) ?? 1) - 1))
    }
  }
  const unsubscribe = client.subscribe('accounts.subscribe', null, (payload) => {
    if (!payload || typeof payload !== 'object' || !('type' in payload)) {
      return
    }
    if (payload.type === 'error') {
      release()
      handlers.onStreamError()
      return
    }
    if (payload.type !== 'ready' && payload.type !== 'snapshot') {
      return
    }
    let snapshot: AccountsSnapshot
    try {
      snapshot = decodeAccountsSnapshot('snapshot' in payload ? payload.snapshot : undefined)
    } catch {
      handlers.onInvalidSnapshot()
      return
    }
    handlers.onSnapshot(snapshot)
  })
  return () => {
    release()
    unsubscribe()
  }
}
