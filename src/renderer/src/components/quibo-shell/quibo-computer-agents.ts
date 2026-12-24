import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { healthRows, readHealth } from './quibo-factory-health'
import type { QuiboMachineOverview } from './quibo-shell-types'

export type QuiboComputerAgents =
  | { state: 'known'; running: number; waiting: number }
  /** The computer answered and does not have the organisation. */
  | { state: 'none' }
  /** The organisation's engine knows no computer by this name. */
  | { state: 'not-listed' }
  | { state: 'unknown' }

type AgentTab = { computerId: string; agent: boolean; waiting: boolean }

/** The organisation's agents on each computer: the engine's by computer name, or its open sessions. */
export function agentsByComputer(
  fleet: readonly QuiboMachineOverview[],
  org: QuiboOrgSummary | null,
  tabs: readonly AgentTab[]
): ReadonlyMap<string, QuiboComputerAgents> {
  const [first] = fleet
  const rows =
    org && first
      ? healthRows(
          readHealth({
            activeComputer: { ...first.computer, isAllMachines: true },
            activeOrg: org,
            snapshot: null,
            fleet
          })
        )
      : []
  return new Map(
    fleet.map(({ computer, orgs, orgsAnswered, snapshot }) => {
      const read = (): QuiboComputerAgents => {
        if (!org || computer.connection !== 'connected') {
          return { state: 'unknown' }
        }
        const own = tabs.filter(({ computerId, agent }) => computerId === computer.id && agent)
        const openWaiting = own.filter(({ waiting }) => waiting).length
        const open = own.length - openWaiting
        const machine = rows.find(({ key }) => key === computer.id)?.machine
        if (machine && machine.used !== null) {
          return {
            state: 'known',
            running: Math.max(machine.used, open),
            waiting: Math.max(machine.waiting ?? 0, openWaiting)
          }
        }
        if (own.length > 0) {
          return { state: 'known', running: open, waiting: openWaiting }
        }
        if (orgsAnswered && !orgs.some(({ name }) => name === org.name)) {
          return { state: 'none' }
        }
        const listRead =
          snapshot?.org.name === org.name &&
          snapshot.online &&
          snapshot.unread?.includes('machines') === false
        return listRead && !machine ? { state: 'not-listed' } : { state: 'unknown' }
      }
      return [computer.id, read()]
    })
  )
}
