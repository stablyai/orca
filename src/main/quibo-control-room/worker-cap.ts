import type { QuiboOrgSummary } from '../../shared/quibo/control-room-types'
import { engineConnect, engineRpc } from './engine-http-client'
import { EngineMachinesSchema, type RawEngineMachine } from './engine-records'
import { readOrgEngineToken, type ConfiguredQuiboOrg } from './org-registry'

const DEFAULT_WORKER_CAP = 5
const CAP_TIMEOUT_MS = 3500

/** Same pick as the Factory Workers tab: the engine's own machine, else the only one with a cap. */
function reportedCap(machines: readonly RawEngineMachine[], selfId: string | null): number | null {
  const capped = machines.filter((machine) => machine.runAgents && machine.maxConcurrent)
  const chosen =
    capped.find((machine) => machine.id === selfId) ?? (capped.length === 1 ? capped[0] : null)
  return chosen?.maxConcurrent ?? null
}

export async function readOrgWorkerCap(org: ConfiguredQuiboOrg): Promise<number | null> {
  const configured = org.maxConcurrent ?? null
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return configured
  }
  const [machines, selfId] = await Promise.all([
    engineRpc(
      org.engineUrl,
      token,
      'machines.list',
      EngineMachinesSchema,
      [],
      CAP_TIMEOUT_MS
    ).catch(() => []),
    engineConnect(org.engineUrl, token, CAP_TIMEOUT_MS).then(
      (info) => info.actor?.machineId ?? null,
      () => null
    )
  ])
  return reportedCap(machines, selfId) ?? configured
}

/** Active workers are summed over the online organisations, so their caps are too. */
export function totalWorkerCap(
  orgs: readonly { summary: QuiboOrgSummary; cap: number | null }[]
): number {
  const online = orgs.filter((org) => org.summary.online)
  const counted = online.length > 0 ? online : orgs.filter((org) => org.cap !== null)
  return counted.length > 0
    ? counted.reduce((sum, org) => sum + (org.cap ?? DEFAULT_WORKER_CAP), 0)
    : DEFAULT_WORKER_CAP
}
