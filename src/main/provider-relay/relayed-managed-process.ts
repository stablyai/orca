import { registerAgentProcess } from '../memory/agent-process-registry'
import type {
  ManagedProviderProcess,
  ProviderProcessExit,
  ProviderRelayStopReason
} from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import type {
  ProviderRelayExit,
  ProviderRelayFailure
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { RELAYED_CHILD_HANDED_OFF, type RelayedProviderChild } from './relayed-provider-child'

/** Past the daemon's own stdin-end, SIGTERM and SIGKILL ladder. */
const RELAY_CLOSE_WAIT_MS = 15_000
/** An exit the proof implies should already be sent; only a stream race can hold it past this. */
const RELAY_EXIT_ARRIVAL_MS = 2_000

const RELAY_FAILURE_WORDS: Record<ProviderRelayFailure, string> = {
  'line-too-large':
    'The agent sent a message too large to relay (over 256 MiB), so Orca stopped it.',
  'line-unreadable': "Orca couldn't read the agent's output, so it stopped the agent.",
  'line-undeliverable': "Orca couldn't keep the agent's output, so it stopped the agent.",
  'spool-unreadable': "Orca lost the agent's saved output, so it stopped the agent."
}

/** Visible words for why the terminal host ended a chat's agent itself; null for an ordinary exit. */
export function providerRelayFailureWords(error: ProviderRelayFailure | undefined): string | null {
  return error ? RELAY_FAILURE_WORDS[error] : null
}

function relayStopReason(exit: ProviderRelayExit | null): ProviderRelayStopReason | undefined {
  if (!exit) {
    return undefined
  }
  if (exit.error) {
    return exit.error
  }
  if (exit.capStopped) {
    return 'cap-stopped'
  }
  if (exit.idleStopped) {
    return 'idle-stopped'
  }
  if (exit.closed) {
    return 'closed'
  }
  return undefined
}

/**
 * The managed-process surface over a relayed agent. The daemon runs the close ladder and the group
 * reap, so a close here is a request to it; exit proof is the daemon's `relayExit`.
 */
export function relayedManagedProcess(
  child: RelayedProviderChild,
  /** During quit, hands the agent to the daemon (true) rather than have a close stop it. */
  handOffOnQuit?: () => Promise<boolean> | null
): ManagedProviderProcess {
  let observed: ProviderProcessExit | null = null
  /** Shared, so every close during quit waits for the one hand-off. */
  let handingOff: Promise<boolean> | null = null
  let lastCloseResult: ProviderProcessCloseResult | null = null
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  const exited = Promise.withResolvers<void>()
  const observe = (): void => {
    if (observed) {
      return
    }
    const relayStop = relayStopReason(child.exited)
    observed = {
      code: child.exitCode,
      signal: child.signalCode,
      processless: false,
      ...(child.outcomeLost ? { outcomeLost: true as const } : {}),
      ...(child.exited?.ownerLost ? { ownerLost: true as const } : {}),
      ...(relayStop ? { relayStop } : {})
    }
    exited.resolve()
    for (const listener of listeners) {
      listener(observed)
    }
    listeners.clear()
  }
  child.once('exit', observe)
  // Counted in resource use like a directly spawned agent, until it ends or is handed to the daemon.
  const releaseAgentMemory = registerAgentProcess(
    child.pid,
    child.pid,
    () => child.exited === null && !child.handedOff
  )
  child.once('close', releaseAgentMemory)
  child.once(RELAYED_CHILD_HANDED_OFF, releaseAgentMemory)
  // An exit emitted before this was built (during the attach) is not emitted again.
  if (child.exited) {
    observe()
  }

  const stderrTail = (): string => {
    const exit = child.exited
    const words = providerRelayFailureWords(exit?.error)
    const tail = exit?.stderrTail ?? child.attachResult?.stderrTail ?? ''
    // First, so a reader that keeps only the start of the tail still says why.
    return words ? `${words}\n${tail}` : tail
  }

  const close = async (): Promise<ProviderProcessCloseResult> => {
    handingOff ??= observed ? null : (handOffOnQuit?.() ?? null)
    if (child.handedOff || (await handingOff)) {
      // Detached on quit: the agent is the daemon's now, and nothing of it is this app's to wait on.
      lastCloseResult = { root: 'exited', tree: 'exited' }
      return lastCloseResult
    }
    if (!observed) {
      // The daemon's close ladder is bounded; a host that stops answering proves nothing.
      const timer = Promise.withResolvers<void>()
      const timeout = setTimeout(timer.resolve, RELAY_CLOSE_WAIT_MS)
      const closing = child.close()
      await Promise.race([exited.promise, timer.promise])
      clearTimeout(timeout)
      // A confirmed close removed the relay, which the daemon removes only once root and tree exit
      // are proven; only a relayExit lost in the stream race can leave this wait empty. Let a still
      // in-flight exit its arrival window, then let the proof stand in for the undelivered status.
      if (!observed && child.closeState().isRemoved) {
        const arrival = Promise.withResolvers<void>()
        const grace = setTimeout(arrival.resolve, RELAY_EXIT_ARRIVAL_MS)
        await Promise.race([exited.promise, arrival.promise])
        clearTimeout(grace)
        if (!observed) {
          child.outcomeLost = true
          observe()
        }
      }
      await closing.catch(() => {})
    } else if (!observed.outcomeLost && child.closeState().isCloseUnproven) {
      await child.close()
    }
    lastCloseResult = observed
      ? {
          root: 'exited',
          tree:
            !observed.outcomeLost && child.closeState().isCloseUnproven ? 'unverifiable' : 'exited'
        }
      : { root: 'live', tree: null }
    return lastCloseResult
  }

  return {
    child,
    supervised: true,
    exitPromise: exited.promise,
    get exitStatus() {
      return observed
    },
    processless: false,
    get rootVerdict() {
      return observed || child.handedOff ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return observed !== null && !observed.outcomeLost && !observed.ownerLost
    },
    executableMissing: false,
    spawnAbsence: null,
    stderrTail,
    get lastCloseResult() {
      return lastCloseResult
    },
    onExit(listener) {
      if (observed) {
        listener(observed)
      } else {
        listeners.add(listener)
      }
    },
    terminateTree: async () => (await close()).tree ?? 'live',
    close: () => close(),
    closeWriter: () => close()
  }
}
