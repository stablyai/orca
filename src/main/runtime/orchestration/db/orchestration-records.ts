import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationAgentKind } from '#shared/agent-status/contracts/agent-status-types'
import type { WorkerDispatchState } from './worker-dispatch/worker-dispatch-state'
import type { DispatchBriefRowFields } from './dispatch-context/dispatch-brief-record'

export const MESSAGE_TYPES = [
  'status',
  'dispatch',
  'worker_done',
  'merge_ready',
  'escalation',
  'handoff',
  'decision_gate',
  'question',
  'heartbeat'
] as const

export type MessageType = (typeof MESSAGE_TYPES)[number]

export type MessagePriority = 'normal' | 'high' | 'urgent'

export type MessageDeliveryContract = 'legacy_direct' | 'current_delivery' | 'audit_only'

export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked'

export type DispatchStatus = 'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken'

export type WorkerReportOutcome = 'succeeded' | 'failed'

export type WorkerReportSettlement =
  | { action: 'settled'; outcome: WorkerReportOutcome; duplicate: boolean }
  | {
      action: 'rejected'
      code:
        | 'unknown_task'
        | 'unknown_dispatch'
        | 'task_dispatch_mismatch'
        | 'inactive_dispatch'
        | 'stale_dispatch'
      reason: string
    }

export type GateStatus = 'pending' | 'resolved' | 'timeout'

export type CoordinatorStatus = 'idle' | 'running' | 'completed' | 'failed'

export type RunRow = {
  id: string
  objective: string
  home_database: string
  coordinator_handle: string | null
  coordinator_pane_key: string | null
  /** Bare coordinator session id; cleared chats use their lineage root. */
  coordinator_orca_session_id: OrcaSessionId | null
  /** The consumer_generation the id was written at; see currentRunCoordinatorOrcaSessionId. */
  coordinator_orca_session_id_generation: number | null
  consumer_generation: number
  legacy: number
  created_at: string
  updated_at: string
}

export type DeliveryStatus = 'outstanding' | 'acknowledged' | 'fenced'

export type DeliveryRow = {
  id: string
  run_id: string
  mailbox_handle: string | null
  consumer_generation: number
  message_ids: string
  status: DeliveryStatus
  created_at: string
  acknowledged_at: string | null
}

export type LegacyAdoptionRow = {
  source_run_id: string
  adopted_run_id: string
  scheduler_state_lost: number
  adopted_at: string
}

export type LegacyPrincipalRole = 'worker' | 'coordinator'

export type LegacyPrincipalStatus = 'committed' | 'settled' | 'revoked'

export type LegacyCompatibilityPrincipalRow = {
  id: string
  run_id: string
  dispatch_id: string | null
  role: LegacyPrincipalRole
  host_scope: string
  terminal_handle: string
  pane_key: string
  launch_token_hash: string
  process_incarnation: string | null
  status: LegacyPrincipalStatus
}

export type LegacyOperationReceiptRow = {
  principal_id: string
  operation_key: string
  method: string
  payload_hash: string
  effect_id: string
  response_json: string
  completed_at: string
}

export type LegacyMailReceiptRow = {
  principal_id: string
  message_id: string
  acknowledged_at: string | null
}

export type QuestionStatus = 'pending' | 'answered' | 'closed'

export type QuestionRow = {
  message_id: string
  run_id: string
  dispatch_id: string
  asker_handle: string
  status: QuestionStatus
  answer_message_id: string | null
  answer_body: string | null
  answered_by_generation: number | null
  created_at: string
  answered_at: string | null
  closed_at: string | null
  /** How it ended with no answer: its asker was told it went unanswered, or no one read it. */
  told: 'unanswered' | 'dropped' | null
}

export type MutationState = 'pending' | 'completed'

export type MutationReceiptRow = {
  caller_fingerprint: string
  request_id: string
  method: string
  payload_hash: string
  state: MutationState
  receipt: string | null
  created_at: string
  updated_at: string
}

export type { WorkerDispatchState } from './worker-dispatch/worker-dispatch-state'

export type WorkerDispatchRow = {
  dispatch_id: string
  runtime_epoch: string | null
  state: WorkerDispatchState
  stage: string
  worktree_id: string | null
  agent_terminal_handle: string | null
  setup_state: string
  effects: string
  residual_resources: string
  start_options: string
  last_error: string | null
  created_at: string
  updated_at: string
}

export type LegacyWorkerTerminalRecoveryRow = {
  dispatch_id: string
  task_id: string
  dispatch_status: DispatchStatus
  contract_version: number
  assignee_handle: string | null
  assignee_pane_key: string | null
  process_incarnation: string | null
  worker_state: WorkerDispatchState
  worktree_id: string | null
  agent_terminal_handle: string | null
}

export type FederatedDispatchRow = {
  dispatch_id: string
  environment_id: string
  environment_name: string
  peer_fingerprint: string
  remote_runtime_epoch: string | null
  protocol_version: number
  remote_worktree_id: string | null
  remote_terminal_handle: string | null
  to_home_imported_sequence: number
  to_home_acknowledged_sequence: number
  home_auto_release_at: string | null
  home_auto_release_state: FederatedHomeAutoReleaseState | null
  created_at: string
  updated_at: string
}

/** The home's own deadline for a host that cannot release settled workers by itself. */
export type FederatedHomeAutoReleaseState = 'armed' | 'ended'

export type RemoteDispatchAttachmentRow = {
  home_run_id: string
  dispatch_id: string
  task_id: string
  home_peer_fingerprint: string
  protocol_version: number
  runtime_epoch: string
  /** Written only by hosts that minted a per-Dispatch capability; never read for authority. */
  capability_hash: string | null
  pane_key: string | null
  process_incarnation: string | null
  state: WorkerDispatchState
  stage: string
  worktree_id: string | null
  terminal_handle: string | null
  setup_state: string
  effects: string
  residual_resources: string
  to_worker_imported_sequence: number
  /** Nesting depth propagated from the Run home; 1 when an old client omitted it. */
  depth: number
  /** Worker-host mailbox generation; the home's dispatch_contexts row is not visible here. */
  consumer_generation: number
  last_error: string | null
  created_at: string
  updated_at: string
}

export type FederationRelayDirection = 'to_home' | 'to_worker'

export type FederationRelayItemRow = {
  dispatch_id: string
  direction: FederationRelayDirection
  sequence: number
  message_id: string
  kind: string
  payload: string
  byte_count: number
  answer_sender_report?: string | null
  acked_at: string | null
  created_at: string
}

export type MessageRow = {
  id: string
  run_id: string
  delivery_contract?: MessageDeliveryContract
  from_handle: string
  to_handle: string
  subject: string
  body: string
  type: MessageType
  priority: MessagePriority
  thread_id: string | null
  payload: string | null
  read: number
  sequence: number
  created_at: string
  delivered_at: string | null
  sender_pane_key: string | null
  answer_sender_snapshot?: string | null
  reply_to?: string | null
  whole_offer_operation_id: string | null
  pointer_enter_pending?: number
  pointer_pty_id?: string | null
  pointer_process_incarnation?: string | null
}

export type TaskRow = {
  id: string
  run_id: string
  parent_id: string | null
  created_by_terminal_handle: string | null
  created_by_pane_key: string | null
  created_by_process_incarnation: string | null
  created_by_run_generation: number | null
  task_title: string | null
  display_name: string | null
  kind: OrchestrationAgentKind | null
  spec: string
  status: TaskStatus
  deps: string
  result: string | null
  created_at: string
  completed_at: string | null
}

export type DispatchContextRow = DispatchBriefRowFields & {
  id: string
  run_id: string
  task_id: string
  contract_version: number
  launch_token_hash: string | null
  assignee_handle: string | null
  assignee_pane_key: string | null
  /** Bare assignee session id; cleared chats use their lineage root. */
  assignee_orca_session_id: OrcaSessionId | null
  /** Written only by hosts that minted a per-Dispatch capability; never read for authority. */
  capability_hash: string | null
  process_incarnation: string | null
  /** When the Dispatch's lifecycle closed (settled, stopping, abandoned); the name predates that. */
  capability_revoked_at: string | null
  /** Dispatch ID is the Attempt identity; retries point to the prior Attempt. */
  retry_of_dispatch_id: string | null
  creator_dispatch_id: string | null
  /** Creator identity; equal to the assignee means a self-dispatch, which adds no nesting depth. */
  creator_handle: string | null
  creator_pane_key: string | null
  /** Bare creator session id; cleared chats use their lineage root. */
  creator_orca_session_id: OrcaSessionId | null
  host_scope: string | null
  status: DispatchStatus
  failure_count: number
  last_failure: string | null
  /** Proven termination cause; null for rows predating STA-4603. */
  termination_reason: TerminalExitCause['kind'] | null
  /** Nesting depth; a root coordinator's worker is 1. Never 0 on a persisted row. */
  depth: number
  /** Bumped on every re-attach; fences the prior consumer's `dispatch:<id>` Delivery. */
  consumer_generation: number
  dispatched_at: string | null
  completed_at: string | null
  created_at: string
  last_heartbeat_at: string | null
  /** Concise passive progress note set by `orchestration task-update --note`; never mailed. */
  progress_note: string | null
  progress_updated_at: string | null
  /** The settled Dispatch whose worker this follow-up continues. */
  follow_up_of_dispatch_id: string | null
  /** When its worker reported with coordinator mail unread, until that mail continues it. */
  follow_up_mail_at: string | null
  /** 'connector' when started in a turn its creator chat's connector conversation woke. */
  creator_turn_source: 'connector' | null
  creator_answer_delivery_id: string | null
  /** What its creator started it for, opaque here (bot items: `bot-item:<uid>`), and the question it
   *  answers (`worker-start --for`); retries inherit both. */
  origin_ref: string | null
  for_message_id: string | null
  /** 1 when this worker, and every worker it starts, starts as a chat wherever one can run. */
  chat_lineage: 1 | null
  /** The one handoff mail it was started for, when certain; a retry or follow-up keeps its
   *  predecessor's, none included. */
  handoff_message_id: string | null
  /** Whom it acts for (JSON, as `bot_conversation_acts_for`), stamped when it was made from its
   *  creator: the creating Dispatch's stamp, else the creating chat's record. Null: the owner, as
   *  every Dispatch from before teammates. */
  acts_for: string | null
  /** Whose work it is (`DispatchStarter`), stamped when it was made: the creating Dispatch's, else
   *  the starting caller's. Null on a Dispatch from before it was stamped. */
  starter_person: string | null
}

export type DecisionGateRow = {
  id: string
  run_id: string
  task_id: string
  question: string
  options: string
  status: GateStatus
  resolution: string | null
  created_at: string
  resolved_at: string | null
}
