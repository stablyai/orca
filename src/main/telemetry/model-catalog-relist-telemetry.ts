import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import type {
  ModelCatalogRelistOutcome,
  ModelCatalogRelistStarted
} from '#shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import {
  AgentModelCatalogListingDeferredError,
  AgentModelCatalogListingStoppedError,
  agentModelCatalogProbeUnavailability
} from '../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { AgentModelCatalogProbeError } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { track } from './client'

export function unavailableRelistOutcome(
  unavailable: AgentSessionUnavailable
): ModelCatalogRelistOutcome {
  switch (unavailable.reason) {
    case 'notSignedIn':
      return 'not_signed_in'
    case 'cliMissing':
      return 'cli_missing'
    case 'agentCommandNotRunnable':
      return 'command_not_runnable'
  }
}

export function errorRelistOutcome(error: unknown): ModelCatalogRelistOutcome {
  const unavailable = agentModelCatalogProbeUnavailability(error)
  if (unavailable) {
    return unavailableRelistOutcome(unavailable)
  }
  if (error instanceof AgentModelCatalogListingStoppedError) {
    return 'stopped'
  }
  if (error instanceof AgentModelCatalogListingDeferredError) {
    return 'deferred'
  }
  if (error instanceof AgentModelCatalogProbeError) {
    switch (error.reason) {
      case 'timeout':
        return 'timeout'
      case 'output-overflow':
        return 'output_overflow'
      case 'exit':
        return 'exit'
      case 'spawn':
        return 'spawn'
      case 'stopped':
        return 'stopped'
    }
  }
  return 'other'
}

export function recordModelCatalogRelist(
  agent: string,
  started: ModelCatalogRelistStarted,
  outcome: ModelCatalogRelistOutcome
): void {
  try {
    track('model_catalog_relist', {
      agent_kind: tuiAgentToAgentKind(agent),
      started,
      outcome
    })
  } catch {
    // Telemetry must never break or delay model listing.
  }
}
