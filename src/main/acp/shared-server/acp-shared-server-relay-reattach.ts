import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import {
  launchRelayedProviderProcess,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { claimProviderRelayLaunch } from '../../provider-relay/provider-relay-shared-agents'
import { isJsonRpcAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { AcpKeptTempFolder } from '../launch/acp-kept-temp-folders'
import { proveKeptAcpAttemptExited } from '../launch/acp-kept-temp-sweep'
import { AcpRelayItemContinuation } from '../process/acp-relay-item-continuation'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import type {
  AcpSharedServerRelayBinding,
  AcpSharedServerRelayPlacement
} from './acp-shared-server-relay'
import type { AcpSharedServerProcess } from './acp-shared-server-types'

export const SHARED_ACP_RELAY_KEEP = { answers: [], lines: [], outstanding: ['session/prompt'] }

export function sharedAcpRelayMarkers(agent: string, ackFloor: AcpSharedServerAckFloor) {
  return {
    ...acpRelayWorkMarkers(agent),
    agent: `acp-shared:${agent}`,
    ackFloor: () => ackFloor,
    continuation: new AcpRelayItemContinuation(false)
  }
}

export function withAcpRelayExitProof(
  managed: ManagedProviderProcess,
  child: RelayedProviderChild,
  folder: AcpKeptTempFolder,
  noteOwnerExited: () => void,
  releaseClaim: () => void
): AcpSharedServerProcess {
  let observed: ProviderProcessExit | null = null
  let closeResult: ProviderProcessCloseResult | null = null
  let removePromise: Promise<void> | null = null
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  child.once(RELAYED_CHILD_HANDED_OFF, () => {
    releaseClaim()
    void folder.removeIfProvenExited(false)
  })
  const acceptExit = (): true => {
    if (child.handedOff) {
      return true
    }
    if (!observed) {
      observed = managed.exitStatus ?? {
        code: null,
        signal: null,
        processless: false,
        outcomeLost: true as const
      }
      releaseClaim()
      noteOwnerExited()
      removePromise = folder.removeIfProvenExited(true).catch(() => undefined)
      listeners.forEach((listener) => listener(observed!))
      listeners.clear()
    }
    return true
  }
  const proveExit = (requestClose: boolean) =>
    child.handedOff
      ? Promise.resolve(true)
      : proveKeptAcpAttemptExited(folder.currentOwner(), {
          requestClose,
          ...(requestClose ? { closeWaitMs: 15_000 } : {}),
          shouldAbort: () => child.handedOff
        }).then((proven) => (child.handedOff ? true : proven ? acceptExit() : false))
  managed.onExit(() => {
    if (observed || child.handedOff) {
      return
    }
    releaseClaim()
    void proveExit(false)
      .catch(() => false)
      .then(
        (proven) =>
          !proven && !observed && !child.handedOff && folder.holdUntilSwept(() => void acceptExit())
      )
  })
  return {
    ...managed,
    get rootVerdict() {
      return observed || child.handedOff ? 'exited' : 'live'
    },
    get exitStatus() {
      return observed
    },
    get lastCloseResult() {
      return closeResult
    },
    onExit: (listener) => (observed ? listener(observed) : void listeners.add(listener)),
    async close() {
      const proven =
        child.handedOff || observed !== null || (await proveExit(true).catch(() => false))
      const done = proven || observed !== null || child.handedOff
      if (done && !child.handedOff) {
        await removePromise
      } else if (!done) {
        releaseClaim()
        folder.holdUntilSwept(() => void acceptExit())
      }
      closeResult = done ? { root: 'exited', tree: 'exited' } : { root: 'live', tree: null }
      return closeResult
    }
  }
}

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
