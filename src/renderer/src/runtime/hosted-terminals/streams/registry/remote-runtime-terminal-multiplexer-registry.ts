import {
  exposeE2eRemoteTerminalMultiplexAckGate,
  resetRemoteRuntimeTerminalE2eState
} from '../diagnostics/remote-runtime-terminal-e2e-control'
import type { RemoteRuntimeTerminalMultiplexerBase } from '../transport/remote-runtime-terminal-multiplexer-base'
import { RemoteRuntimeTerminalMultiplexer } from '../transport/remote-runtime-terminal-multiplexer'
import {
  onRuntimeEnvironmentRevisionsPublished,
  onRuntimeEnvironmentsRetired
} from '../../../rpc/environment-revisions/runtime-environment-revision'

import { onServerRefused } from '@/runtime/rpc/compatibility/too-old-servers'

const multiplexers = new Map<string, RemoteRuntimeTerminalMultiplexer>()

// Older hosts close a shared stream when any one of its terminals ends, so theirs get one each:
// a pane retrying an ended terminal would otherwise keep cutting off all the others.
const hostsCuttingSharedStreams = new Set<string>()
const soleTerminalMultiplexers = new Set<RemoteRuntimeTerminalMultiplexerBase>()

// Copied: close callbacks may synchronously register another transport for the same machine.
const openMultiplexers = (): RemoteRuntimeTerminalMultiplexerBase[] => [
  ...multiplexers.values(),
  ...soleTerminalMultiplexers
]

// Why: a removed or replaced machine's streams end for good, before its new revision is published.
onRuntimeEnvironmentsRetired((environmentIds) => {
  const retired = new Set(environmentIds)
  for (const multiplexer of openMultiplexers()) {
    if (retired.has(multiplexer.pairingId)) {
      multiplexer.closeForEnvironmentRetirement()
    }
  }
})

// A re-pair, or a host listed only after its terminal opened, fences an open stream's sends. Recoverable close lets panes rebind only after same-machine proof, preventing silent input loss.
onRuntimeEnvironmentRevisionsPublished(() => {
  for (const multiplexer of openMultiplexers()) {
    if (!multiplexer.matchesCurrentEnvironmentRevision()) {
      multiplexer.closeForEnvironmentReplacement()
    }
  }
})

onServerRefused((environmentId) => {
  for (const multiplexer of openMultiplexers()) {
    if (multiplexer.environmentId === environmentId) {
      multiplexer.closeForRefusedServer()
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
  if (window.api.runtimeEnvironments.previewOnly || hostsCuttingSharedStreams.has(environmentId)) {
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
