import type { DispatchCreator } from '../dispatch-depth'
import type { RetainedWorkerAuthority } from '../worker-terminal/worker-terminal-transfer'

export type StartingWorkerDispatchParams = {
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
  taskDisplayName?: string
  taskKind?: 'worker' | 'reviewer'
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
  /** The Dispatch whose answered question starts this follow-up; the claim refuses once a newer attempt replaced it. */
  answersDispatch?: string
  /** What the creator started it for; a retry or follow-up without one keeps its earlier start's. */
  originRef?: string
  /** The question it was started to answer; a retry or follow-up without one keeps its earlier start's. */
  forMessageId?: string
  /** `forMessageId` was the caller's only open question, not one it named. */
  questionInferred?: boolean
  /** Its worker, and the workers under it, start as chats; a retry or follow-up keeps its earlier start's. */
  chatLineage?: boolean
  /** The handoff mail it is started for; never given for a retry or follow-up, which keeps its predecessor's. */
  handoffMessageId?: string
}
