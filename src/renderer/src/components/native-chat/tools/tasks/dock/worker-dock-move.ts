import { createContext } from 'react'
import {
  readWorkerMoveTargets,
  type WorkerMoveTarget,
  type WorkerStartPlaces
} from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import type { WorkerStartChoice } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-start-choices'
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

/** Where and on which agent a new worker starts: the "Runs on" row's `on` or `pool` (neither:
 *  here), and its agent (null: the default). */
export type WorkerDockStartPlace = Pick<WorkerStartChoice, 'on' | 'pool'> & {
  agent: string | null
}

/** Present where the dock's owner can start workers as its chat; absent, the panel offers no New worker. */
export type WorkerDockStart = {
  /** The hosts and pools a new worker can start on; null when the coordinator could not say. */
  loadPlaces: () => Promise<WorkerStartPlaces | null>
  /** Starts a worker as the chat where `place` says; rejects with the host's reason. */
  start: (spec: string, place: WorkerDockStartPlace) => Promise<void>
  /** The "Runs on" row and agent this chat last started a worker with. */
  remembered: () => { place: string; agent: string | null } | null
  remember: (choice: { place: string; agent: string | null }) => void
}

export const WorkerDockStartContext = createContext<WorkerDockStart | null>(null)
