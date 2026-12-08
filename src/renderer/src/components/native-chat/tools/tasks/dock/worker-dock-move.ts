import { createContext } from 'react'
import {
  readWorkerMoveTargets,
  type WorkerMoveTarget
} from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import type { WorkerDockRowView } from './WorkerDockRow'

/** A computer a worker can move to: this one (`here`) or a paired server. */
export type WorkerDockMoveTarget = WorkerMoveTarget

/** Present where the dock's owner can move its workers; absent, rows offer no Move. */
export type WorkerDockMove = {
  loadTargets: () => Promise<WorkerDockMoveTarget[]>
  move: (row: WorkerDockRowView, to: WorkerDockMoveTarget) => void
}

export const WorkerDockMoveContext = createContext<WorkerDockMove | null>(null)

export const readWorkerDockMoveTargets = readWorkerMoveTargets
