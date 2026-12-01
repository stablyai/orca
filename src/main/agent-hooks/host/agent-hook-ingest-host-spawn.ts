import type { IngestHostMessagePort } from './agent-hook-ingest-host-protocol'

export type SpawnedAgentHookIngestProcess = {
  readonly port: IngestHostMessagePort
  onExit(listener: (code: number) => void): void
  kill(): void
}

export type AgentHookIngestHostSpawner = () => SpawnedAgentHookIngestProcess

let spawner: AgentHookIngestHostSpawner | null = null

export function setAgentHookIngestHostSpawner(next: AgentHookIngestHostSpawner | null): void {
  spawner = next
}

export function getAgentHookIngestHostSpawner(): AgentHookIngestHostSpawner | null {
  return spawner
}
