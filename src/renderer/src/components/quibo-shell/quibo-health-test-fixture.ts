import type {
  QuiboAgentClaim,
  QuiboEngineTicket,
  QuiboMachineHealth,
  QuiboMachineSummary,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE
export const ago = (ms: number): string => new Date(Date.now() - ms).toISOString()

export const org: QuiboOrgSummary = {
  id: 'acme',
  name: 'Acme',
  initials: 'AC',
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 0,
  runningAgentsCount: 0,
  error: null
}
export const studio: QuiboComputerOption = {
  id: 'local',
  label: 'This computer',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null
}
export const builder: QuiboComputerOption = {
  ...studio,
  id: 'builder',
  label: 'Builder',
  target: { kind: 'environment', environmentId: 'builder' },
  transport: 'tailnet',
  isLocal: false
}
export const laptop: QuiboComputerOption = {
  ...builder,
  id: 'laptop',
  label: 'Laptop',
  target: { kind: 'environment', environmentId: 'laptop' },
  online: false,
  connection: 'offline'
}
export const allMachines: QuiboComputerOption = {
  ...studio,
  id: 'all',
  label: 'All Machines',
  isLocal: false,
  isAllMachines: true
}

export const uuid = (number: number): string => `00000${number}-0000-4000-8000-000000000000`
export const ticket = (
  number: number,
  title: string,
  status: string,
  reason: string | null = null,
  createdAgo = 3 * DAY
): QuiboEngineTicket => ({
  id: uuid(number),
  number,
  cardId: `T-${number}`,
  title,
  body: '',
  status,
  reason,
  workflowName: 'feature',
  createdAt: ago(createdAgo),
  updatedAt: ago(createdAgo / 12)
})
export const claim = (number: number, machineId: string, status = 'running'): QuiboAgentClaim => ({
  ticketId: uuid(number),
  cardId: `T-${number}`,
  ticketTitle: '',
  machineId,
  machineName: machineId,
  role: null,
  claimedAt: ago(MINUTE),
  expiresAt: ago(-MINUTE),
  status
})
export const machine = (
  name: string,
  changes: Partial<QuiboMachineSummary> = {}
): QuiboMachineSummary => ({
  id: name,
  name: `${name}.local`,
  kind: 'computer',
  runAgents: true,
  lastSeenAt: ago(10_000),
  online: true,
  maxConcurrent: 2,
  blockedReason: null,
  ...changes
})
export const snapshot = (changes: Partial<QuiboOrgSnapshot> = {}): QuiboOrgSnapshot => ({
  org,
  online: true,
  error: null,
  actorKind: 'person',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [
    ticket(101, 'Checkout page keeps the cart after sign-in', 'running'),
    ticket(100, 'Show the delivery date', 'done')
  ],
  approvals: [],
  claims: [claim(101, 'studio')],
  machines: [machine('studio')],
  projects: [],
  unread: [],
  syncedAt: ago(0),
  ...changes
})
export const health = (
  hostname: string,
  changes: Partial<QuiboMachineHealth> = {}
): QuiboMachineHealth => ({
  hostname,
  address: null,
  cpuPercent: 31,
  memoryUsedGb: 18.4,
  memoryTotalGb: 32,
  memoryFreeGb: 13.6,
  memoryFreePercent: 43,
  workerSlotsActive: 1,
  workerSlotsMax: 2,
  engineOnline: true,
  notionConnected: false,
  loadAvg1m: 2.41,
  loadAvg5m: 2.1,
  loadAvg15m: 1.87,
  diskTotalGb: 494,
  diskUsedGb: 282,
  diskFreeGb: 212,
  ...changes
})
export const overview = (
  computer: QuiboComputerOption,
  reading: QuiboOrgSnapshot | null,
  measured: QuiboMachineHealth | null
): QuiboMachineOverview => ({
  computer,
  health: measured,
  orgs: reading ? [reading.org] : [],
  orgsAnswered: reading !== null,
  snapshot: reading,
  otherOrgSnapshots: [],
  claudeLimits: {
    fiveHourPercent: null,
    fiveHourReset: null,
    weeklyPercent: null,
    weeklyReset: null
  }
})
