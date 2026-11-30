import type { MessagePortMain } from 'electron'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import type { HookTransportInterferenceReport } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type {
  EnrichedAgentHookEventPayload,
  PaneKeyAliasPersistenceListener
} from '../server/server-types'
import type { AgentHookMainCallbackMethod, AgentHookStatusBatch } from './agent-hook-host-protocol'

export type AgentHookHostSpawner = {
  spawn: () => HostedWorkerThread
  connectDirectPort: (worker: HostedWorkerThread) => MessagePortMain | null
}

export type AgentHookHostStartedResult = {
  port: number
  token: string
  env: string
  endpointFilePath: string | null
  rows: EnrichedAgentHookEventPayload[]
}

export type AgentHookHostCallbacks = {
  onStatusBatch: (batch: AgentHookStatusBatch) => void
  onClaudeStatusLine: (event: ClaudeStatusLineRateLimits) => void
  onTransportInterference: (report: HookTransportInterferenceReport) => void
  onPaneKeyAliasPersist: PaneKeyAliasPersistenceListener
  onMainRpc: (method: AgentHookMainCallbackMethod, args: unknown[]) => Promise<unknown> | unknown
  onHostLost: (reason: string) => void
}

let installedSpawner: AgentHookHostSpawner | null = null

/** Electron main installs the UtilityWorkerHost-backed spawner; Node hosts and tests leave it null. */
export function setAgentHookHostSpawner(spawner: AgentHookHostSpawner | null): void {
  installedSpawner = spawner
}

export function getAgentHookHostSpawner(): AgentHookHostSpawner | null {
  return installedSpawner
}
