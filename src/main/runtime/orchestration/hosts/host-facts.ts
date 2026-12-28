import type { HostFacts } from '#shared/orchestration/hosts/host-registry-contract'
import { parseHostResources } from '#shared/orchestration/hosts/host-resources-parse'
import {
  COMPUTER_USE_STATES,
  type HostComputerUse
} from '#shared/orchestration/hosts/host-fleet-role-contract'

export type HostFactsRuntime = {
  readonly parts: {
    readonly orchestration: {
      callOrchestrationWorkerServer(
        selector: string,
        method: string,
        params: unknown,
        timeoutMs?: number
      ): Promise<unknown>
    }
  }
}

// A host that cannot answer this fast is no place for new work right now.
const FACTS_TIMEOUT_MS = 5_000
/** Facts older than this are asked again before a placement reads them. */
export const HOST_FACTS_MAX_AGE_MS = 10 * 60_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

async function readAgents(runtime: HostFactsRuntime, environmentId: string) {
  try {
    const agents = await runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      'preflight.detectAgents',
      {},
      FACTS_TIMEOUT_MS
    )
    return Array.isArray(agents) ? agents.filter((a): a is string => typeof a === 'string') : null
  } catch {
    // An older host or one that cannot detect: unknown, never "none installed".
    return null
  }
}

/** The computer use a host offers; null from a host that does not say (older, or fleet off there). */
export function parseHostComputerUse(value: unknown): HostComputerUse | null {
  if (!isRecord(value)) {
    return null
  }
  const state = COMPUTER_USE_STATES.find((known) => known === value.state)
  return state ? { state, reason: stringOrNull(value.reason) } : null
}

/** Asks a paired host about itself; throws when it does not answer. */
export async function probeHostFacts(
  runtime: HostFactsRuntime,
  environmentId: string,
  now: () => Date = () => new Date()
): Promise<HostFacts> {
  const status = await runtime.parts.orchestration.callOrchestrationWorkerServer(
    environmentId,
    'status.get',
    undefined,
    FACTS_TIMEOUT_MS
  )
  const record = isRecord(status) ? status : {}
  const descriptor = isRecord(record.hostDescriptor) ? record.hostDescriptor : {}
  return {
    os: stringOrNull(record.hostPlatform),
    appVersion: stringOrNull(record.appVersion),
    machineName: stringOrNull(record.machineName),
    installationId: stringOrNull(descriptor.installationId),
    agents: await readAgents(runtime, environmentId),
    resources: parseHostResources(record.hostResources),
    computerUse: parseHostComputerUse(record.hostComputerUse),
    observedAt: now().toISOString()
  }
}

/** Facts a resource check reads are this recent at most (free RAM moves fast). */
export const HOST_RESOURCES_MAX_AGE_MS = 30_000

export function hostFactsAreFresh(
  facts: HostFacts | null,
  nowMs: number,
  maxAgeMs: number = HOST_FACTS_MAX_AGE_MS
): boolean {
  return !!facts && nowMs - Date.parse(facts.observedAt) < maxAgeMs
}
