import {
  exposeE2eRemoteTerminalMultiplexAckGate,
  resetRemoteRuntimeTerminalE2eState
} from '../diagnostics/remote-runtime-terminal-e2e-control'
import type { RemoteRuntimeTerminalMultiplexerBase } from '../transport/remote-runtime-terminal-multiplexer-base'
import { RemoteRuntimeTerminalMultiplexer } from '../transport/remote-runtime-terminal-multiplexer'
import {
  onRuntimeEnvironmentRevisionsChanged,
  onRuntimeEnvironmentsRetired
} from '../../../rpc/environment-revisions/runtime-environment-revision'

const multiplexers = new Map<string, RemoteRuntimeTerminalMultiplexer>()

// Older hosts close a shared stream when any one of its terminals ends, so theirs get one each:
// a pane retrying an ended terminal would otherwise keep cutting off all the others.
const hostsCuttingSharedStreams = new Set<string>()
const soleTerminalMultiplexers = new Set<RemoteRuntimeTerminalMultiplexerBase>()

// Close callbacks may synchronously register another transport for the same machine.
function affectedMultiplexers(
  environmentIds: readonly string[]
): RemoteRuntimeTerminalMultiplexerBase[] {
  const changed = new Set(environmentIds)
  return [...multiplexers.values(), ...soleTerminalMultiplexers].filter((multiplexer) =>
    changed.has(multiplexer.pairingId)
  )
}

// Why: a removed or replaced machine's streams end for good, before its new revision is published.
onRuntimeEnvironmentsRetired((environmentIds) => {
  for (const multiplexer of affectedMultiplexers(environmentIds)) {
    multiplexer.closeForEnvironmentRetirement()
  }
})

// Re-pair leaves old streams open but fences their sends. Recoverable close lets panes rebind only after same-machine proof, preventing silent input loss.
onRuntimeEnvironmentRevisionsChanged((environmentIds) => {
  for (const multiplexer of affectedMultiplexers(environmentIds)) {
    if (!multiplexer.matchesCurrentEnvironmentRevision()) {
      multiplexer.closeForEnvironmentReplacement()
    }
  }
})

function releaseRemoteRuntimeTerminalMultiplexer(
  environmentId: string,
  multiplexer: RemoteRuntimeTerminalMultiplexerBase
): void {
  soleTerminalMultiplexers.delete(multiplexer)
  if (multiplexers.get(environmentId) === multiplexer) {
    multiplexers.delete(environmentId)
  }
}

export function getRemoteRuntimeTerminalMultiplexer(
  environmentId: string
): RemoteRuntimeTerminalMultiplexer {
  exposeE2eRemoteTerminalMultiplexAckGate(multiplexers)
  if (hostsCuttingSharedStreams.has(environmentId)) {
    const sole = new RemoteRuntimeTerminalMultiplexer(
      environmentId,
      releaseRemoteRuntimeTerminalMultiplexer,
      true
    )
    soleTerminalMultiplexers.add(sole)
    return sole
  }
  let multiplexer = multiplexers.get(environmentId)
  if (multiplexer && !multiplexer.matchesCurrentEnvironmentRevision()) {
    multiplexer.closeForEnvironmentReplacement()
    multiplexer = undefined
  }
  if (!multiplexer) {
    multiplexer = new RemoteRuntimeTerminalMultiplexer(
      environmentId,
      releaseRemoteRuntimeTerminalMultiplexer,
      false,
      (cutBy) => hostsCuttingSharedStreams.add(cutBy)
    )
    multiplexers.set(environmentId, multiplexer)
  }
  return multiplexer
}

export function prewarmRemoteRuntimeTerminalMultiplexer(environmentId: string) {
  const warm = getRemoteRuntimeTerminalMultiplexer(environmentId)
  let claimed = false
  return {
    release: warm.prewarm(),
    take(target: string) {
      // Only the creating pane may claim its isolated channel, and only while still registered.
      if (
        !claimed &&
        target === environmentId &&
        soleTerminalMultiplexers.has(warm) &&
        warm.matchesCurrentEnvironmentRevision()
      ) {
        claimed = true
        return warm
      }
      return getRemoteRuntimeTerminalMultiplexer(target)
    }
  }
}

export function resetRemoteRuntimeTerminalMultiplexersForTests(): void {
  multiplexers.clear()
  hostsCuttingSharedStreams.clear()
  soleTerminalMultiplexers.clear()
  resetRemoteRuntimeTerminalE2eState()
}
