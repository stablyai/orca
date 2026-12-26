import { useMemo, useState } from 'react'
import type {
  JoinablePool,
  JoinablePoolDetails,
  JoinedWorker,
  WorkerJoinLinkCreateResult
} from '../../../src/shared/orchestration/worker-join/worker-join-contract'

/** The worker-join sheet open now; Remove and Delete pool pass through a confirm. */
export type WorkerJoinSheet =
  | { kind: 'register' }
  | { kind: 'linkTtl' }
  | { kind: 'linkResult'; result: WorkerJoinLinkCreateResult }
  | { kind: 'links' }
  | { kind: 'worker'; worker: JoinedWorker }
  | { kind: 'remove'; worker: JoinedWorker }
  | { kind: 'pool'; details: JoinablePoolDetails }
  | { kind: 'deletePool'; pool: string }
  | { kind: 'installCommand'; pool: string }
  | { kind: 'createPool' }
  | { kind: 'editPool'; pool: JoinablePool }

export type WorkerJoinSheets = {
  sheet: WorkerJoinSheet | null
  open: (sheet: WorkerJoinSheet) => void
  close: () => void
}

export function useWorkerJoinSheets(): WorkerJoinSheets {
  const [sheet, setSheet] = useState<WorkerJoinSheet | null>(null)
  return useMemo(() => ({ sheet, open: setSheet, close: () => setSheet(null) }), [sheet])
}

/** Runs onLink (state setters only) once each time linkIntent turns true; in render, so the stale tab never paints. */
export function useJoinLinkIntent(linkIntent: boolean, onLink: () => void): void {
  const [seen, setSeen] = useState(false)
  if (linkIntent !== seen) {
    setSeen(linkIntent)
    if (linkIntent) {
      onLink()
    }
  }
}
