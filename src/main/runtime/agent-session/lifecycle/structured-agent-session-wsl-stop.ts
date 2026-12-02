import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { isNewerDaemonRelayClient } from '../../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  providerRelayChannel,
  type ProviderRelayChannel
} from '../../../provider-relay/provider-relay-channel'
import { providerRelayCloseProven } from '../../../provider-relay/provider-relay-chat-drop'
import { hasAttachedProviderRelay } from '../../../provider-relay/provider-relay-attached-agents'
import { keptProviderRelayUnread } from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import {
  wslProviderCloseProofs,
  type WslProviderCloseProofs
} from '../../../provider-process/wsl-provider-close-proof'

const CLOSE_CONCURRENCY = 8
const WSL_CHAT_SETTLE_MS = 40_000

type ListedRelay = { instance: string; channel: ProviderRelayChannel; info: ProviderRelayInfo }
type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type DirectCloseScope = { runtimeId: string; proofs: WslProviderCloseProofs | null }

async function listOutstandingRelays(): Promise<ListedRelay[] | null> {
  const route = providerRelayRoute()
  if (!route) {
    return []
  }
  const clients = await route.all().catch(() => null)
  if (!clients) {
    return null
  }
  const starts = await mapWithConcurrency(clients, CLOSE_CONCURRENCY, async (client) => {
    const identity = client.getDaemonIdentity()
    if (!identity) {
      return null
    }
    if (!identity.providerRelay) {
      return []
    }
    const channel = providerRelayChannel(client)
    const listing = await channel.list().catch(() => null)
    if (listing?.daemonInstance !== identity.launchNonce) {
      return null
    }
    return listing.relays
      .filter(
        (info) =>
          info.exit === null ||
          info.treeCloseUnproven ||
          info.attached ||
          info.pendingCount > 0 ||
          keptProviderRelayUnread(info)
      )
      .map((info) => ({ channel, instance: identity.launchNonce, info }))
  })
  return providerRelayRoute() !== route || starts.some((start) => start === null)
    ? null
    : starts.flatMap((start) => start ?? [])
}

/** Count output and unanswered relay work too, even when the structured host holds no chat handle. */
export async function countWslStopOutstandingRelays(): Promise<number | null> {
  return (await listOutstandingRelays())?.length ?? null
}

function sameRelay(record: ReturnType<ChatHost['deps']['store']['getRecord']>, row: ListedRelay) {
  const placement = record && agentSessionRunPlacement(record)
  return (
    placement?.kind === 'relayed' &&
    placement.relayId === row.info.relayId &&
    placement.daemon.instance === row.instance
  )
}

export async function settleStructuredAgentSessionWslStop(
  signal: AbortSignal | undefined,
  lastDesktop: () => boolean,
  runtimeId = '',
  proofs?: WslProviderCloseProofs | null
): Promise<number | null> {
  const deadline = AbortSignal.timeout(WSL_CHAT_SETTLE_MS)
  const host = getStructuredAgentSessionHost()
  const current = () =>
    !signal?.aborted &&
    !deadline.aborted &&
    lastDesktop() &&
    getStructuredAgentSessionHost() === host
  return withTimeout(
    Promise.resolve(proofs === undefined ? wslProviderCloseProofs() : proofs)
      .then((resolved) => settle(host, current, { runtimeId, proofs: resolved }))
      .catch(() => null),
    WSL_CHAT_SETTLE_MS,
    null
  )
}

async function settle(
  host: ChatHost | null | undefined,
  current: () => boolean,
  { runtimeId, proofs }: DirectCloseScope
) {
  const initial = await listOutstandingRelays()
  if (!initial || !current()) {
    return null
  }
  const failedRebinds = await mapWithConcurrency(
    initial.filter(({ info }) => !info.attached && keptProviderRelayUnread(info)),
    CLOSE_CONCURRENCY,
    async (row) => {
      const id = row.info.chatKey
      const matches = () =>
        !!host &&
        sameRelay(host.deps.store.getRecord(id), row) &&
        row.channel.client.getDaemonIdentity()?.launchNonce === row.instance
      if (!host || !current() || !matches() || isNewerDaemonRelayClient(row.channel.client)) {
        return true
      }
      return (
        (await host.mutations
          .rebindKeptAgent(id, () => current() && matches())
          .catch(() => 'unresolved')) === 'unresolved'
      )
    }
  )
  if (!current() || failedRebinds.some(Boolean)) {
    return null
  }

  const replayed = await listOutstandingRelays()
  if (!replayed || !current()) {
    return null
  }
  const byInstance = new Map<string, Map<string, ListedRelay>>()
  for (const row of replayed) {
    let rows = byInstance.get(row.instance)
    if (!rows) {
      rows = new Map()
      byInstance.set(row.instance, rows)
    }
    rows.set(row.info.relayId, row)
  }
  const failedChats = host
    ? await mapWithConcurrency(host.loadedSessionIds(), CLOSE_CONCURRENCY, async (id) => {
        const record = host.deps.store.getRecord(id)
        const placement = record && agentSessionRunPlacement(record)
        const row =
          placement?.kind === 'relayed'
            ? byInstance.get(placement.daemon.instance)?.get(placement.relayId)
            : undefined
        if (
          placement?.kind === 'relayed' &&
          (!row ||
            keptProviderRelayUnread(row.info) ||
            row.info.pendingCount > 0 ||
            isNewerDaemonRelayClient(row.channel.client))
        ) {
          return true
        }
        if (!current() || !record) {
          return true
        }
        return host
          .close(
            id,
            'user-close',
            (work) => {
              const latest = host.deps.store.getRecord(id)
              return (
                current() &&
                work.sessionId === id &&
                latest?.lease.runtimeFence === record.lease.runtimeFence &&
                (!row ||
                  (hasAttachedProviderRelay(id) &&
                    sameRelay(latest, row) &&
                    row.channel.client.getDaemonIdentity()?.launchNonce === row.instance))
              )
            },
            row
              ? undefined
              : (owner, child, stillOwns) => {
                  if (!proofs || !runtimeId) {
                    throw new Error('WSL direct provider close proof is unavailable')
                  }
                  return proofs.begin(
                    {
                      fence: child.fence,
                      generation: child.generation,
                      sessionId: id,
                      runtimeId,
                      owner
                    },
                    () => current() && stillOwns()
                  )
                }
          )
          .then(
            () => false,
            (error: unknown) => {
              host.deps.logger.warn('WSL chat close could not be settled', {
                scope: 'wsl-chat-stop',
                sessionId: id,
                error
              })
              return true
            }
          )
      })
    : []
  if (!current() || failedChats.some(Boolean)) {
    return null
  }

  const detached = await listOutstandingRelays()
  if (!detached || !current()) {
    return null
  }
  const failedCloses = await mapWithConcurrency(detached, CLOSE_CONCURRENCY, async (row) => {
    const { channel, info, instance } = row
    if (
      !current() ||
      info.attached ||
      info.pendingCount > 0 ||
      keptProviderRelayUnread(info) ||
      isNewerDaemonRelayClient(channel.client) ||
      channel.client.getDaemonIdentity()?.launchNonce !== instance
    ) {
      return true
    }
    return !providerRelayCloseProven(
      await channel.closeDrained(info.relayId, instance).catch(() => null)
    )
  })
  const remaining = await listOutstandingRelays()
  if (!remaining || (await proofs?.hasPending()) || !current()) {
    return null
  }
  return (
    Math.max(remaining.length, failedCloses.filter(Boolean).length) +
    (host?.chatSessionCount() ?? 0)
  )
}
