import {
  launchRelayedProviderProcess,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import { isJsonRpcAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { AcpKeptTempFolder } from '../launch/acp-kept-temp-folders'
import { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import {
  SHARED_ACP_RELAY_KEEP,
  sharedAcpRelayMarkers,
  withAcpRelayExitProof,
  type AcpSharedServerRelayBinding,
  type AcpSharedServerRelayPlacement
} from './acp-shared-server-relay'
import type { AcpSharedServerProcess } from './acp-shared-server-types'

export async function reattachRelayedSharedServerProcess(input: {
  relay: KeptProviderRelay
  folder: AcpKeptTempFolder
  agent: string
  daemon: AcpSharedServerRelayPlacement['daemon']
}): Promise<{
  managed: AcpSharedServerProcess
  placement: AcpSharedServerRelayPlacement
  relay: AcpSharedServerRelayBinding
}> {
  const { relay, folder, agent, daemon } = input
  const chatKey = relay.info.chatKey
  const ackFloor = new AcpSharedServerAckFloor()
  let durableCheck: (force: boolean) => Promise<boolean> = async () => true
  let floor = Number.POSITIVE_INFINITY
  const releaseClaim = claimProviderRelayLaunch(chatKey)
  let attached
  try {
    attached = await launchRelayedProviderProcess(
      { command: '', args: [], cwd: '', env: {} },
      {
        chatKey,
        attach: relay,
        markers: sharedAcpRelayMarkers(agent, ackFloor),
        keep: SHARED_ACP_RELAY_KEEP,
        servesManyFolders: true,
        durable: (force) => durableCheck(force),
        passWhileHeld: (line) => isJsonRpcAnswerAbove(line, floor)
      }
    )
  } catch (error) {
    releaseClaim()
    throw error
  }
  if (!attached) {
    releaseClaim()
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  floor = attached.child.attachResult?.maxClientRequestId ?? 0
  const startedAtMs =
    folder.currentOwner().agentProcess?.startedAtMs ??
    (await readProcessStartTimeMs(attached.child.pid).catch(() => null))
  const managed = withAcpRelayExitProof(
    attached.managed,
    attached.child,
    folder,
    attached.child.noteOwnerExited,
    releaseClaim
  )
  return {
    managed,
    placement: {
      kind: 'relayed',
      relayId: relay.info.relayId,
      daemon,
      ...(startedAtMs !== null ? { agentStartTimeMs: startedAtMs } : {})
    },
    relay: {
      chatKey,
      relayId: relay.info.relayId,
      child: attached.child,
      folder,
      ackFloor,
      reattached: true,
      bindDurable: (fn) => {
        durableCheck = fn
      }
    }
  }
}
