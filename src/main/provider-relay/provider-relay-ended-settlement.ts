import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { connectedRelayClient } from './provider-relay-connected-client'
import {
  forgetKeptProviderRelay,
  forgetProviderRelayListingEntry,
  forgetProviderRelayRunVerdict,
  invalidateProviderRelayLookup,
  keptProviderRelay,
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  keptProviderRelayUnread,
  type KeptProviderRelay
} from './provider-relay-launch-inventory'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  providerRelayRebinding
} from './provider-relay-kept-rebind'
import { captureProviderRelayObservation } from './provider-relay-ownership'
import {
  keptProviderRelayStart,
  providerRelayDeleteRunCurrent,
  providerRelayDeleteRunGate,
  type ProviderRelayDeleteRun
} from './provider-relay-delete-proof'
import { providerRelayPlacedRunOf } from './provider-relay-placed-records'
import { providerRelayRunGate, type ProviderRelayRunLiveness } from './provider-relay-run-liveness'
import {
  providerRelayAgentShared,
  sharedProviderRelayPartEnded
} from './provider-relay-shared-agents'

const SETTLE_LIST_TIMEOUT_MS = 3_000

async function verifySingleRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  instance: string
): Promise<{ verdict: ProviderRelayRunLiveness; relayGone: boolean } | null> {
  const { channel, info } = relay
  const settleObservation = captureProviderRelayObservation(instance, info.relayId)
  const listed = await withTimeout(
    channel.list(SETTLE_LIST_TIMEOUT_MS, [info.relayId]).catch(() => null),
    SETTLE_LIST_TIMEOUT_MS,
    null
  )
  if (
    !listed ||
    (listed.daemonInstance !== undefined && listed.daemonInstance !== instance) ||
    channel.daemonInstance !== instance
  ) {
    return null
  }
  const current = listed.relays.find((entry) => entry.relayId === info.relayId)
  if (!current) {
    settleObservation?.()
    return { verdict: 'gone', relayGone: true }
  }
  if (!keptProviderRelayOutstanding(current)) {
    return { verdict: 'gone', relayGone: true }
  }
  return sharedProviderRelayPartEnded(
    chatKey,
    current,
    instance,
    providerRelayPlacedRunOf(chatKey)?.placement ?? null
  )
    ? { verdict: 'gone', relayGone: false }
    : { verdict: 'kept', relayGone: false }
}

/**
 * Settles a kept relay that could not be reattached (already exited, `treeCloseUnproven`, or
 * failed attach). Retries closing an ended relay when its tree is unproven or no unread output
 * remains, then verifies only that relay on its own daemon start before falling back to the gate.
 */
export async function settleEndedKeptProviderRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  options: { endedSince?: boolean; newerRefused?: boolean; connected: boolean }
): Promise<null> {
  const { channel, info } = relay
  const endedSince = options.endedSince === true
  const endedUnattachable =
    (info.exit !== null && !keptProviderRelayAttachable(info, relay.reportsOutputEnded)) ||
    endedSince
  const instance = relay.daemonInstance ?? null
  const onSameStart = (): boolean => instance !== null && channel.daemonInstance === instance
  let closed: boolean | null = null
  if (
    endedUnattachable &&
    options.connected &&
    (!instance || channel.daemonInstance === instance) &&
    (info.treeCloseUnproven === true ||
      (!providerRelayAgentShared(info.agent) && !keptProviderRelayUnread(info)))
  ) {
    const reply = await channel.close(info.relayId).catch(() => null)
    const value = jsonProperty(reply, 'closed')
    if (typeof value === 'boolean' && onSameStart()) {
      closed = value
    }
  }
  const needsVerification = !endedUnattachable || info.treeCloseUnproven === true || endedSince
  let verdict: ProviderRelayRunLiveness
  let relayGone = false
  if (closed !== null) {
    verdict = closed ? 'gone' : 'kept'
    relayGone = closed
  } else if (!needsVerification) {
    verdict = 'gone'
    relayGone = !providerRelayAgentShared(info.agent)
  } else {
    const single =
      options.connected && onSameStart() ? await verifySingleRelay(chatKey, relay, instance!) : null
    if (single !== null) {
      verdict = single.verdict
      relayGone = single.relayGone
    } else {
      verdict = await providerRelayRunGate(chatKey, 'unknown')
    }
  }
  if (verdict !== 'gone') {
    throw new KeptProviderRelayUnreachableError(
      chatKey,
      options.newerRefused === true && verdict === 'kept' ? 'newer-orca' : 'unreachable'
    )
  }
  return finishSettlement(chatKey, relay, relayGone)
}

/** Retry reaping an exited relay's unproven tree before asking its daemon start again. */
export async function settleEndedKeptProviderRelayForDelete(
  chatKey: string,
  relay: KeptProviderRelay,
  captured: ProviderRelayDeleteRun
): Promise<null> {
  if (relay.info.treeCloseUnproven) {
    const { info, channel } = relay
    const sameRun = () =>
      keptProviderRelayStart(relay) === captured.daemon.instance &&
      providerRelayDeleteRunCurrent(chatKey, captured)
    if (info.exit === null || info.relayId !== captured.relayId || !sameRun()) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    await channel.close(info.relayId).catch(() => null)
    if (!sameRun()) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    invalidateProviderRelayLookup(captured.daemon.instance, info.relayId)
    if ((await providerRelayDeleteRunGate(chatKey, captured)) !== 'gone') {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
  }
  if (!providerRelayDeleteRunCurrent(chatKey, captured)) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  return finishSettlement(chatKey, relay, !providerRelayAgentShared(relay.info.agent))
}

function finishSettlement(chatKey: string, relay: KeptProviderRelay, relayGone: boolean): null {
  forgetKeptProviderRelay(chatKey, relay)
  forgetProviderRelayRunVerdict(chatKey)
  if (relay.daemonInstance && relayGone) {
    forgetProviderRelayListingEntry(relay.daemonInstance, relay.info.relayId)
  }
  if (providerRelayRebinding(chatKey)) {
    throw new KeptProviderRelayEndedError(chatKey)
  }
  return null
}

/** Settles an already-exited, unattachable listed relay before launch preflight spends subprocess work. */
export async function settleListedEndedProviderRelay(chatKey: string): Promise<void> {
  const relay = keptProviderRelay(chatKey)
  if (
    !relay ||
    relay.info.exit === null ||
    keptProviderRelayAttachable(relay.info, relay.reportsOutputEnded)
  ) {
    return
  }
  const connected = (await connectedRelayClient(relay.channel.client)) !== null
  await settleEndedKeptProviderRelay(chatKey, relay, { connected })
}
