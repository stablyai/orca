import { z } from 'zod'
import {
  isCloudChatAgent,
  type CloudChatAgent
} from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { workerStartOptions } from '../launch/worker-launch-observation'

/** Kept in a Dispatch's start options: what runs in a vendor's cloud, why, and on which commit. */
export type CloudWorker = {
  agent: CloudChatAgent
  /** The chat whose limit it counts toward. Always the attested caller: a Dispatch's creator is
   *  missing when a start leaves out `--from`. */
  startedBy: string
  /** The starting agent's own words, shown to the person. */
  why: string
  repo: string
  branch: string
  commit: string
}

const Saved = lazyZodSchema(() =>
  z.object({
    agent: z.string().refine(isCloudChatAgent),
    startedBy: z.string(),
    why: z.string(),
    repo: z.string(),
    branch: z.string(),
    commit: z.string()
  })
)

export function readCloudWorker(startOptions: string): CloudWorker | null {
  const saved = Saved.safeParse(workerStartOptions(startOptions).cloud)
  return saved.success ? saved.data : null
}

/** Null for a Dispatch whose worker runs on a computer. */
export function cloudWorkerOf(db: OrchestrationDb, dispatchId: string): CloudWorker | null {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return worker ? readCloudWorker(worker.start_options) : null
}

export function isCloudWorkerDispatch(db: OrchestrationDb, dispatchId: string | null): boolean {
  return dispatchId !== null && cloudWorkerOf(db, dispatchId) !== null
}
