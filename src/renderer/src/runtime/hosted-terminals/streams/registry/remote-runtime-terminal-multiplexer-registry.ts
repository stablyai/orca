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

// Close callbacks may synchronously register another transport for the same machine.
function affectedMultiplexers(
  environmentIds: readonly string[]
): RemoteRuntimeTerminalMultiplexer[] {
  const changed = new Set(environmentIds)
  return [...multiplexers.values()].filter((multiplexer) => changed.has(multiplexer.pairingId))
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
  if (multiplexers.get(environmentId) === multiplexer) {
    multiplexers.delete(environmentId)
  }
}

export function getRemoteRuntimeTerminalMultiplexer(
  environmentId: string
): RemoteRuntimeTerminalMultiplexer {
  exposeE2eRemoteTerminalMultiplexAckGate(multiplexers)
  let multiplexer = multiplexers.get(environmentId)
  if (multiplexer && !multiplexer.matchesCurrentEnvironmentRevision()) {
    multiplexer.closeForEnvironmentReplacement()
    multiplexer = undefined
  }
  if (!multiplexer) {
    multiplexer = new RemoteRuntimeTerminalMultiplexer(
      environmentId,
      releaseRemoteRuntimeTerminalMultiplexer
    )
    multiplexers.set(environmentId, multiplexer)
  }
  return multiplexer
}

export function resetRemoteRuntimeTerminalMultiplexersForTests(): void {
  multiplexers.clear()
  resetRemoteRuntimeTerminalE2eState()
}
