import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import type { AcpKeptTempFolder } from '../launch/acp-kept-temp-folders'
import { proveKeptAcpAttemptExited } from '../launch/acp-kept-temp-sweep'
import { AcpRelayItemContinuation } from '../process/acp-relay-item-continuation'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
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
      void folder.removeIfProvenExited(true)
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
      if (child.handedOff) {
        closeResult = { root: 'exited', tree: 'exited' }
        return closeResult
      }
      const proven = observed !== null || (await proveExit(true).catch(() => false))
      if (child.handedOff) {
        closeResult = { root: 'exited', tree: 'exited' }
        return closeResult
      }
      if (!proven && !observed) {
        releaseClaim()
        folder.holdUntilSwept(() => void acceptExit())
      }
      closeResult = proven ? { root: 'exited', tree: 'exited' } : { root: 'live', tree: null }
      return closeResult
    }
  }
}
