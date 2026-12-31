import { connectedRelayClient } from './provider-relay-connected-client'
import {
  keptProviderRelayAttachable,
  providerRelayAgentOpensEnded,
  type KeptProviderRelay
} from './provider-relay-launch-inventory'
import { carriedFor, reattachedChildren, relayOf, track } from './provider-relay-attached-agents'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  noteKeptProviderRelayAttach
} from './provider-relay-kept-rebind'
import { relayedManagedProcess } from './relayed-managed-process'
import { readProviderRelayErrorCode } from '../daemon/protocol/provider-relay-error'
import type { ProviderRelayChannel } from './provider-relay-channel'
import type { ProviderRelayLaunch, RelayedProviderProcess } from './provider-relay-launch'
import type { RelayedProviderChild } from './relayed-provider-child'

type CreateRelayedChild = (
  channel: ProviderRelayChannel,
  relayId: string,
  pid: number,
  launch: ProviderRelayLaunch,
  passWhileHeld?: (line: string) => boolean
) => RelayedProviderChild

function windowsAccessDenied(error: unknown): boolean {
  return (
    process.platform === 'win32' &&
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'EACCES' || error.code === 'EPERM')
  )
}

/**
 * A shared agent kept from before this app started, attached once for every chat it serves from
 * its last acked line. One that can't be attached refuses the launch: it may still run, and a
 * direct spawn beside it would be a second writer on its chats' threads.
 */
export async function attachSharedProviderRelay(
  relay: KeptProviderRelay,
  launch: ProviderRelayLaunch,
  createChild: CreateRelayedChild
): Promise<RelayedProviderProcess> {
  const { channel, info } = relay
  let connectionError: unknown
  if (
    !keptProviderRelayAttachable(info, relay.reportsOutputEnded, relay.daemonInstance) ||
    !(await connectedRelayClient(channel.client, (error) => {
      connectionError = error
    }))
  ) {
    throw new KeptProviderRelayUnreachableError(
      launch.chatKey,
      windowsAccessDenied(connectionError) ? 'access-denied' : 'unreachable'
    )
  }
  const child = createChild(channel, info.relayId, info.pid, launch, launch.passWhileHeld)
  noteKeptProviderRelayAttach(info.relayId)
  const settled = await child.start(info.ackedSeq).then(
    (attach) => ({ attach, notFound: false }),
    (error: unknown) => {
      noteKeptProviderRelayAttach(info.relayId, error)
      return { attach: null, notFound: readProviderRelayErrorCode(error) === 'relay_not_found' }
    }
  )
  if (
    !settled.attach ||
    (settled.attach.exit !== null && !providerRelayAgentOpensEnded(info.agent))
  ) {
    channel.release(info.relayId)
    if (settled.attach) {
      await channel.detach(info.relayId).catch(() => {})
    }
    throw settled.attach || settled.notFound
      ? new KeptProviderRelayEndedError(launch.chatKey)
      : new KeptProviderRelayUnreachableError(launch.chatKey, 'attach-failed')
  }
  relayOf.set(child, relay)
  reattachedChildren.add(child)
  carriedFor.get(child)?.take(child.attachResult?.openWork)
  track(launch.chatKey, child, launch.markers)
  return { managed: relayedManagedProcess(child), child, reattached: true }
}
