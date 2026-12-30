import type { ProviderRelayInfo } from '../protocol/daemon-provider-relay-protocol'
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import type { ListSessionsResult } from '../protocol/daemon-rpc-contract'
import {
  countEndedDaemonRelays,
  countRunningDaemonWork,
  listCollectedDaemonRelays
} from '../protocol/daemon-running-work'
import type { DaemonClient } from '../transport/client/daemon-client'
import { isIdleCleanupDisconnectError } from './daemon-cleanup-probes'
import { DaemonOperationCanceledError } from './daemon-endpoint-adoption'
import { requestIdleRetirement } from './daemon-idle-retirement'
import type { CleanupDaemonForProtocolOptions } from './daemon-spawner-types'

/** Closing an exited relay is quick; one that isn't leaves the daemon to refuse retirement. */
const ENDED_RELAY_CLOSE_TIMEOUT_MS = 2_000

type EndedRelaysRetirement =
  /** Work runs, output is uncollected, or the daemon can't say: keep it. */
  | { outcome: 'keep' }
  /** The daemon found itself idle and is exiting. */
  | { outcome: 'retiring'; endedRelayCount: number }
  /** It refused, yet still runs nothing: only a plain shutdown ends it. */
  | { outcome: 'refused'; endedRelayCount: number }
  /** The connection dropped before its answer, so it may be exiting. */
  | { outcome: 'unanswered'; endedRelayCount: number; error: unknown }

function throwIfCanceled(options: CleanupDaemonForProtocolOptions | undefined): void {
  if (options?.isCanceled?.()) {
    throw new DaemonOperationCanceledError('Daemon cleanup canceled')
  }
}

async function listRelaysWhenNothingRuns(
  client: DaemonClient,
  listed: ListSessionsResult | null
): Promise<ProviderRelayInfo[] | null> {
  return listed && countRunningDaemonWork(listed) === 0
    ? listCollectedDaemonRelays(client, listed)
    : null
}

/**
 * Asks a daemon that runs nothing to retire by itself: `shutdownIfIdle` checks and stops in one
 * step inside the daemon, so work another app just started is never ended. Its ended relays are
 * closed first, because a daemon holding any refuses. One whose process tree it never proved gone
 * can't be closed (#57828), so that daemon always refuses; the caller may then send `shutdown`,
 * and the listing is repeated right before that to keep the unguarded window short. Null without
 * `unlessRunning`: that stop is unconditional.
 */
export async function retireDaemonRunningNothing(
  client: DaemonClient,
  listed: ListSessionsResult | null,
  options: CleanupDaemonForProtocolOptions | undefined
): Promise<EndedRelaysRetirement | null> {
  if (options?.unlessRunning !== true) {
    return null
  }
  const relays = await listRelaysWhenNothingRuns(client, listed)
  if (!listed || !relays) {
    return { outcome: 'keep' }
  }
  throwIfCanceled(options)
  const endedRelayCount = countEndedDaemonRelays(listed)
  await Promise.allSettled(
    relays
      .filter((relay) => relay.treeCloseUnproven !== true)
      .map((relay) =>
        client.request('relayClose', { relayId: relay.relayId }, ENDED_RELAY_CLOSE_TIMEOUT_MS)
      )
  )
  throwIfCanceled(options)
  try {
    if (await requestIdleRetirement(client, options.isCanceled)) {
      return { outcome: 'retiring', endedRelayCount }
    }
  } catch (error) {
    if (!isIdleCleanupDisconnectError(error)) {
      throw error
    }
    return { outcome: 'unanswered', endedRelayCount, error }
  }
  const relisted = await client
    .request<ListSessionsResult>('listSessions', undefined)
    .catch(() => null)
  return (await listRelaysWhenNothingRuns(client, relisted))
    ? { outcome: 'refused', endedRelayCount }
    : { outcome: 'keep' }
}

/** A daemon already retiring, or gone before it answered, is past canceling. */
function needsShutdown(retirement: EndedRelaysRetirement | null): boolean {
  return !retirement || retirement.outcome === 'refused'
}

export function assertShutdownMayProceed(
  client: DaemonClient,
  retirement: EndedRelaysRetirement | null,
  options: CleanupDaemonForProtocolOptions | undefined
): void {
  if (!needsShutdown(retirement)) {
    return
  }
  throwIfCanceled(options)
  if (!client.isConnected()) {
    throw new DaemonConnectionLostError('Daemon disconnected before shutdown')
  }
}

/** Unlike retirement, `shutdown` also ends work another app started since the last listing. */
export async function requestShutdownUnlessRetiring(
  client: DaemonClient,
  retirement: EndedRelaysRetirement | null
): Promise<void> {
  if (retirement?.outcome === 'unanswered') {
    throw retirement.error
  }
  if (needsShutdown(retirement)) {
    await client.request('shutdown', { killSessions: true })
  }
}

export function keepsClientOnBusy(
  options: CleanupDaemonForProtocolOptions | undefined,
  reusableClient: DaemonClient | null
): boolean {
  return options?.keepClientOnBusy === true && reusableClient?.isConnected() === true
}
