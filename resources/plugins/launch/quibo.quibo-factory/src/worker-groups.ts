import type { Worker, Workers, WorkerStatus } from './workers-protocol'

const GROUPS = [
  { status: 'running', title: 'Running', tone: 'success' },
  { status: 'waiting', title: 'Waiting', tone: 'warning' },
  { status: 'error', title: 'Error', tone: 'danger' },
  { status: 'idle', title: 'Idle', tone: 'neutral' }
] as const satisfies readonly { status: WorkerStatus; title: string; tone: string }[]

export const toneOf = (worker: Worker) =>
  GROUPS.find(({ status }) => status === worker.status)!.tone

/** The panel's sections with a matching worker; those of an unknown organisation come last. */
export function groupWorkers(
  list: NonNullable<Workers['list']>,
  matches: (worker: Worker) => boolean
) {
  return [
    ...GROUPS.map(({ status, title }) => ({ status, title, workers: list.groups[status] })),
    { status: 'unassigned', title: 'Unassigned', workers: list.unassigned }
  ]
    .map((group) => ({ ...group, workers: group.workers.filter(matches) }))
    .filter((group) => group.workers.length > 0)
}
