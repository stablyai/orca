import * as z from 'zod'
import { queryOptions, skipToken } from '@tanstack/react-query'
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
import { hostConnectionEpoch } from '../query/host-status-query'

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

/** Kept by the accounts stream or an `accounts.list` read, never fetched. */
export const accountsSnapshotOptions = (hostId: string) =>
  queryOptions<AccountsSnapshot | null, Error, AccountsSnapshot | null, HostQueryKey>({
    queryKey: accountsSnapshotKey(hostId),
    queryFn: skipToken,
    gcTime: Infinity,
    meta: { streamBacked: true, persist: accountsSnapshotFamily.persist }
  })

type AccountsSnapshotEvent =
  | { type: 'snapshot'; snapshot: AccountsSnapshot }
  | { type: 'invalid' | 'error' }

type AccountsListener = (event: AccountsSnapshotEvent) => void
type AccountsStream = {
  listeners: Set<AccountsListener>
  latest?: { event: AccountsSnapshotEvent; epoch: string }
  stop: () => void
}

const accountsStreams = new WeakMap<RpcClient, AccountsStream>()

/** The desktop's `accounts.subscribe` stream, decoded: rate-limit polls and account switches as they happen. */
export function subscribeAccountsSnapshots(
  client: RpcClient,
  handlers: {
    onSnapshot: (snapshot: AccountsSnapshot) => void
    onInvalidSnapshot: () => void
    onStreamError: () => void
  }
): () => void {
  const listener: AccountsListener = (event) => {
    if (event.type === 'snapshot') {
      handlers.onSnapshot(event.snapshot)
    } else if (event.type === 'invalid') {
      handlers.onInvalidSnapshot()
    } else {
      handlers.onStreamError()
    }
  }
  let stream = accountsStreams.get(client)
  if (!stream) {
    const opened: AccountsStream = { listeners: new Set([listener]), stop: () => {} }
    accountsStreams.set(client, opened)
    const publish = (event: AccountsSnapshotEvent) => {
      if (accountsStreams.get(client) === opened) {
        opened.latest = { event, epoch: hostConnectionEpoch(client) }
        for (const accept of opened.listeners) {
          accept(event)
        }
      }
    }
    try {
      opened.stop = subscribeAccountsWire(client, publish)
    } catch {
      publish({ type: 'error' })
    }
    stream = opened
  } else {
    const joined = stream
    stream.listeners.add(listener)
    const last = stream.latest
    queueMicrotask(() => {
      if (
        last &&
        joined.latest === last &&
        last.epoch === hostConnectionEpoch(client) &&
        joined.listeners.has(listener)
      ) {
        listener(last.event)
      }
    })
  }
  const joined = stream
  return () => {
    if (joined.listeners.delete(listener) && joined.listeners.size === 0) {
      accountsStreams.delete(client)
      joined.stop()
    }
  }
}

function subscribeAccountsWire(client: RpcClient, publish: AccountsListener): () => void {
  let snapshot: AccountsSnapshot | null = null
  let rosterRevision: number | undefined
  return client.subscribe('accounts.subscribe', null, (payload) => {
    if (!payload || typeof payload !== 'object' || !('type' in payload)) {
      return
    }
    if (payload.type === 'error') {
      snapshot = null
      publish({ type: 'error' })
      return
    }
    if (payload.type === 'usageDelta') {
      const delta = AccountUsageDeltaSchema.safeParse(payload)
      if (!snapshot || !delta.success || delta.data.rosterRevision !== rosterRevision) {
        snapshot = null
        publish({ type: 'invalid' })
        return
      }
      snapshot = {
        ...snapshot,
        rateLimits: applyAccountUsageUpdates(snapshot.rateLimits, delta.data.updates)
      }
      publish({ type: 'snapshot', snapshot })
      return
    }
    if (payload.type !== 'ready' && payload.type !== 'snapshot') {
      return
    }
    try {
      snapshot = decodeAccountsSnapshot('snapshot' in payload ? payload.snapshot : undefined)
    } catch {
      snapshot = null
      publish({ type: 'invalid' })
      return
    }
    rosterRevision = readAccountsRosterRevision(payload)
    publish({ type: 'snapshot', snapshot })
  })
}
