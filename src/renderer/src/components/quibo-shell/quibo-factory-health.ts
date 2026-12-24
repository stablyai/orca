import type {
  QuiboEngineTicket,
  QuiboFailureReport,
  QuiboMachineHealth,
  QuiboMachineSummary,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboRepeatedFailure
} from '../../../../shared/quibo/control-room-types'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { waitsForLaunch } from './quibo-held-ticket'
import { pipelineComputers, type QuiboPipelineComputer } from './quibo-pipeline-computers'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export type HealthReading = QuiboPipelineComputer & {
  health: QuiboMachineHealth | null
  healthChecking: boolean
}

/** A computer as an engine knows it. */
export type HealthMachine = QuiboMachineSummary & {
  /** Agents at work; null when that could not be read. */
  used: number | null
  /** Agents that wait for a person and use no slot; null like `used`. */
  waiting: number | null
}

/** A connected computer, a computer only the engine knows, or both when their names match. */
export type HealthRow = {
  key: string
  name: string
  reading: HealthReading | null
  machine: HealthMachine | null
}

export type WaitCause = 'approval' | 'budget' | 'computer' | 'no-computer' | 'slot' | 'other'
export type WaitingTicket<T extends QuiboEngineTicket> = {
  ticket: T
  /** Null when the engine gives no reason and its computers do not explain it. */
  cause: WaitCause | null
}

type HealthInput = {
  activeComputer: QuiboComputerOption
  activeOrg: QuiboOrgSummary
  snapshot: QuiboOrgSnapshot | null
  fleet: readonly QuiboMachineOverview[]
}

export function readHealth(input: HealthInput): HealthReading[] {
  const { activeComputer, activeOrg, fleet } = input
  const known = pipelineComputers(input).filter(({ computer }) => !computer.isAllMachines)
  // Why: a computer that never answered may run this organisation, so it must not go missing.
  const silent: QuiboPipelineComputer[] = activeComputer.isAllMachines
    ? fleet
        .filter(
          ({ computer, orgs, orgsAnswered }) =>
            (computer.connection !== 'connected' || orgsAnswered === false) &&
            !orgs.some(({ name }) => name === activeOrg.name)
        )
        .map(({ computer, healthChecking }) => ({
          computer,
          name: computer.label,
          snapshot: null,
          state: healthChecking || computer.connection === 'connecting' ? 'loading' : 'offline',
          error: null
        }))
    : []
  return [...known, ...silent].map((entry) => {
    const overview = fleet.find(({ computer }) => computer.id === entry.computer.id)
    const health = overview?.health ?? null
    return {
      ...entry,
      name: health?.hostname || entry.name,
      health,
      healthChecking: overview?.healthChecking ?? false
    }
  })
}

/** Hosts from before this tab send neither slots nor blocked computers. */
export function isOlderComputer({ state, snapshot }: HealthReading): boolean {
  return state === 'ready' && snapshot?.unread === undefined
}

function readMachines(readings: readonly HealthReading[]): HealthMachine[] {
  const byId = new Map<string, HealthMachine>()
  for (const { state, snapshot } of readings) {
    if (state !== 'ready' || !snapshot) {
      continue
    }
    for (const machine of snapshot.machines) {
      const held = snapshot.claims.filter(({ machineId }) => machineId === machine.id)
      const waiting = held.filter(({ status }) => claimWaits(status)).length
      const claimsKnown = snapshot.unread && !snapshot.unread.includes('claims')
      const candidate = {
        ...machine,
        used: claimsKnown ? held.length - waiting : null,
        waiting: claimsKnown ? waiting : null
      }
      const current = byId.get(machine.id)
      const isNewer = (candidate.lastSeenAt ?? '') > (current?.lastSeenAt ?? '')
      const knowsMore = current?.used === null && candidate.used !== null
      if (!current || knowsMore || (isNewer && !(current.used !== null && !claimsKnown))) {
        byId.set(machine.id, candidate)
      }
    }
  }
  return [...byId.values()]
}

const hostKey = (name: string): string => name.toLowerCase().replace(/\.local$/, '')

/** A computer and its machine in the engine: the same name, else the machine its own token is for. */
export function healthRows(readings: readonly HealthReading[]): HealthRow[] {
  const machines = readMachines(readings)
  const matched = new Set<string>()
  const hostNames = new Set(
    readings.flatMap(({ name, computer }) => [name, computer.label]).map(hostKey)
  )
  // A copied token must not turn one computer into another that is here under its own name.
  const own = ({ snapshot, state }: HealthReading): HealthMachine | null => {
    const machine =
      state === 'ready' ? machines.find(({ id }) => id === snapshot?.actorMachineId) : undefined
    return machine && !matched.has(machine.id) && !hostNames.has(hostKey(machine.name))
      ? machine
      : null
  }
  const rows: HealthRow[] = readings.map((reading) => {
    const names = [reading.name, reading.computer.label].map(hostKey)
    const same = machines.filter(({ name }) => names.includes(hostKey(name)))
    const machine = same.length === 1 ? same[0] : own(reading)
    if (machine) {
      matched.add(machine.id)
    }
    return { key: reading.computer.id, name: reading.name, reading, machine }
  })
  for (const machine of machines) {
    if (!matched.has(machine.id)) {
      rows.push({ key: `machine:${machine.id}`, name: machine.name, reading: null, machine })
    }
  }
  return rows
}

const canClaim = ({ runAgents, online, blockedReason }: HealthMachine): boolean =>
  runAgents && online && !blockedReason

/** Slots over every computer that takes tickets now; null while any of them is unknown. */
export function agentSlots(rows: readonly HealthRow[]): { used: number; total: number } | null {
  const total = { used: 0, total: 0 }
  for (const { machine } of rows) {
    if (!machine || !canClaim(machine)) {
      continue
    }
    if (machine.used === null || !machine.maxConcurrent) {
      return null
    }
    total.used += machine.used
    total.total += machine.maxConcurrent
  }
  return total
}

// The engine writes these reasons; one this list misses is still shown in its own words.
const BUDGET_REASON = /budget is used up/
const COMPUTER_REASON =
  /is blocked: |stopped claiming: | is offline$|^Run agents is off|has no machine to run agents/

const QUEUED = new Set(['open', 'waiting', 'needs-approval'])

/** Oldest first; ticket numbers only go up. A ticket held for Launch is not in the queue. */
export function waitingTickets<T extends QuiboEngineTicket>(
  tickets: readonly T[],
  rows: readonly HealthRow[],
  machinesKnown: boolean
): WaitingTicket<T>[] {
  const slots = agentSlots(rows)
  const noComputer = machinesKnown && !rows.some(({ machine }) => machine && canClaim(machine))
  const full = slots !== null && slots.total > 0 && slots.used >= slots.total
  const causeOf = ({ status, reason }: T): WaitCause | null => {
    if (status === 'needs-approval') {
      return 'approval'
    }
    if (reason && BUDGET_REASON.test(reason)) {
      return 'budget'
    }
    if (reason && COMPUTER_REASON.test(reason)) {
      return 'computer'
    }
    if (reason && status === 'waiting') {
      return 'other'
    }
    // The engine leaves a ticket it has no slot or computer for untouched.
    return noComputer ? 'no-computer' : full ? 'slot' : null
  }
  return tickets
    .filter((ticket) => QUEUED.has(ticket.status) && !ticket.heldBy && !waitsForLaunch(ticket))
    .sort((a, b) => a.number - b.number)
    .map((ticket) => ({ ticket, cause: causeOf(ticket) }))
}

/** Computers that share a database report the same tickets. */
export function mergeFailures(
  reports: Iterable<QuiboFailureReport | undefined>
): QuiboRepeatedFailure[] {
  const byTicket = new Map<string, QuiboRepeatedFailure>()
  for (const report of reports) {
    for (const failure of report?.status === 'ready' ? report.failures : []) {
      if (failure.failures > (byTicket.get(failure.ticketId)?.failures ?? 0)) {
        byTicket.set(failure.ticketId, failure)
      }
    }
  }
  return [...byTicket.values()].sort(
    (a, b) => b.failures - a.failures || b.lastFailedAt.localeCompare(a.lastFailedAt)
  )
}
