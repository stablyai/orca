import type { DispatchCreator } from '../dispatch-depth'
import type { RetainedWorkerAuthority } from '../worker-terminal/worker-terminal-transfer'
import type { WorkerCapacityRequest } from './worker-capacity-admission'

export type CreateStartingWorkerDispatchParams = {
  taskId?: string
  taskSpec?: string
  /** The paired coordinator's ID for this Task: an existing one is reopened, else the new one takes it. */
  adoptTaskId?: string
  taskRunId?: string
  taskCreatedByTerminalHandle?: string
  taskCreatedByPaneKey?: string
  taskCreatedByProcessIncarnation?: string
  taskCreatedByRunGeneration?: number
  taskTitle?: string
  taskDeps?: string[]
  taskParentId?: string
  startOptions: unknown
  launchTokenHash?: string
  retryOf?: string
  runtimeEpoch?: string
  federation?: {
    environmentId: string
    environmentName: string
    peerFingerprint: string
    protocolVersion: number
  }
  mutationReceipt?: {
    callerFingerprint: string
    requestId: string
    method: string
    payloadHash: string
  }
  /** Who is dispatching, for nesting depth. Required so a new caller must decide. */
  creator: DispatchCreator
  maxDepth: number
  /** A worker's own Dispatch that authorized this helper; it must still be the creator here. */
  requiredCreatorDispatchId?: string
  /** The settled Dispatch whose worker this follow-up continues; only one follow-up claims it. */
  followUpOf?: string
  retainedChat?: { authority: RetainedWorkerAuthority; worktreeId: string; effects: unknown[] }
  /** Another mutation's pending receipt (a send's follow-up), told what this start accepted. */
  acceptedBy?: { callerFingerprint: string; requestId: string }
  /** The Dispatch whose unread mail this follow-up's Task tells it to check, moved to it in the claim. */
  takesMailOf?: string
  /** What the creator started it for; a retry or follow-up without one keeps its earlier start's. */
  originRef?: string
  /** The question it was started to answer; a retry or follow-up without one keeps its earlier start's. */
  forMessageId?: string
  /** Its worker, and the workers under it, start as chats; a retry or follow-up keeps its earlier start's. */
  chatLineage?: boolean
  /** This host's worker limits; the count and this start's row share one write transaction. */
  capacity?: WorkerCapacityRequest
}
