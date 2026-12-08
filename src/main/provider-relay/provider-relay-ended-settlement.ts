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
  instance: string,
  requireTreeCloseProof: boolean
): Promise<{
  verdict: ProviderRelayRunLiveness
  relayGone: boolean
  treeCloseUnproven: boolean
  exited: boolean
} | null> {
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
    return { verdict: 'gone', relayGone: true, treeCloseUnproven: false, exited: true }
  }
  if (
    !keptProviderRelayOutstanding(current) &&
    !keptProviderRelayAttachable(current, relay.reportsOutputEnded, instance) &&
    (!requireTreeCloseProof || current.treeCloseUnproven !== true)
  ) {
    return {
      verdict: 'gone',
      relayGone: current.treeCloseUnproven !== true,
      treeCloseUnproven: current.treeCloseUnproven === true,
      exited: current.exit !== null
    }
  }
  return sharedProviderRelayPartEnded(
    chatKey,
    current,
    instance,
    providerRelayPlacedRunOf(chatKey)?.placement ?? null
  )
    ? { verdict: 'gone', relayGone: false, treeCloseUnproven: false, exited: current.exit !== null }
    : {
        verdict: 'kept',
        relayGone: false,
        treeCloseUnproven: current.treeCloseUnproven === true,
        exited: current.exit !== null
      }
}

/**
 * Settles a kept relay that could not be reattached (already exited, `treeCloseUnproven`, or
 * failed attach). Retries closing an ended relay when its tree is unproven or no unread output
 * remains, then verifies only that relay on its own daemon start before falling back to the gate.
 */
export async function settleEndedKeptProviderRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  options: {
    endedSince?: boolean
    newerRefused?: boolean
    connected: boolean
    requireTreeCloseProof?: boolean
  }
): Promise<null> {
  const { channel, info } = relay
  const endedSince = options.endedSince === true
  const requireTreeCloseProof = options.requireTreeCloseProof === true
  const endedUnattachable =
    (info.exit !== null &&
      !keptProviderRelayAttachable(info, relay.reportsOutputEnded, relay.daemonInstance)) ||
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
  const needsVerification =
    !endedUnattachable || endedSince || (requireTreeCloseProof && info.treeCloseUnproven === true)
  let verdict: ProviderRelayRunLiveness
  let relayGone = false
  let treeCloseUnproven = info.treeCloseUnproven === true
  let exited = info.exit !== null || endedSince
  let verifiedLive = false
  if (closed !== null) {
    verdict = closed || (exited && !requireTreeCloseProof) ? 'gone' : 'kept'
    relayGone = closed
    if (!closed) {
      treeCloseUnproven = true
    }
  } else if (!needsVerification) {
    verdict = 'gone'
    relayGone = !providerRelayAgentShared(info.agent) && info.treeCloseUnproven !== true
  } else {
    const single =
      options.connected && onSameStart()
        ? await verifySingleRelay(chatKey, relay, instance!, requireTreeCloseProof)
        : null
    if (single !== null) {
      verdict = single.verdict
      relayGone = single.relayGone
      treeCloseUnproven = single.treeCloseUnproven
      exited = exited || single.exited
      verifiedLive = verdict === 'kept' && !exited
    } else {
      verdict = await providerRelayRunGate(
        chatKey,
        'unknown',
        requireTreeCloseProof ? { requireTreeCloseProof: true } : undefined
      )
      const refreshed = keptProviderRelay(chatKey)
      if (verdict === 'kept' && refreshed?.info.relayId === info.relayId) {
        treeCloseUnproven = refreshed.info.treeCloseUnproven === true
        exited = exited || refreshed.info.exit !== null
        verifiedLive = !exited
      }
    }
  }
  if (verdict !== 'gone') {
    const reason =
      options.newerRefused === true && verdict === 'kept'
        ? 'newer-orca'
        : exited && treeCloseUnproven && verdict === 'kept'
          ? 'tree-close-unproven'
          : verifiedLive && !endedUnattachable && options.connected
            ? 'attach-failed'
            : 'unreachable'
    throw new KeptProviderRelayUnreachableError(chatKey, reason)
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
    keptProviderRelayAttachable(relay.info, relay.reportsOutputEnded, relay.daemonInstance)
  ) {
    return
  }
  const connected = (await connectedRelayClient(relay.channel.client)) !== null
  await settleEndedKeptProviderRelay(chatKey, relay, { connected })
}
