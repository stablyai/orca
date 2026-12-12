import { useMemo, useState } from 'react'
import type {
  JoinablePool,
  JoinedWorker
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'

/** The worker-join dialog open now on the Fleet page. */
export type WorkerJoinDialog =
  | { kind: 'link' }
  | { kind: 'pool' }
  | { kind: 'remove'; worker: JoinedWorker }
  | { kind: 'deletePool'; pool: string }
  | { kind: 'editPool'; pool: JoinablePool }

export type WorkerJoinDialogs = {
  dialog: WorkerJoinDialog | null
  open: (dialog: WorkerJoinDialog) => void
  close: () => void
}

export function useWorkerJoinDialogs(): WorkerJoinDialogs {
  const [dialog, setDialog] = useState<WorkerJoinDialog | null>(null)
  return useMemo(() => ({ dialog, open: setDialog, close: () => setDialog(null) }), [dialog])
}
