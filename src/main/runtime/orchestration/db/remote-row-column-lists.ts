import { everyColumnOf, selectColumns } from './row-column-lists'
import type { RemoteRunLinkRow } from './remote-owned/remote-run-links'
import type {
  RemoteDispatchRow,
  RemoteOwnedQuestionRow
} from './remote-owned/remote-dispatch-records'
import type { PairedServerAskRow } from './federation/paired-server-asks-store'

const DISPATCH_FIELDS = [
  'dispatch_id',
  'conversation_id',
  'run_id',
  'environment_id',
  'task_id',
  'status',
  'worker_state',
  'last_failure',
  'agent',
  'last_report',
  'dispatched_at',
  'completed_at',
  'progress_note',
  'progress_updated_at',
  'stop_owed',
  'stop_count',
  'stop_attempt',
  'stop_retries',
  'stop_retry_at',
  'stop_last_error',
  'task_settled_here',
  'settlement_answered',
  'created_at',
  'updated_at',
  'creator_orca_session_id',
  'creator_pane_key',
  'creator_handle',
  'creator_turn_source',
  'asker_proven',
  'worktree_id'
] as const
export const REMOTE_DISPATCH_COLUMNS = everyColumnOf<RemoteDispatchRow>()(DISPATCH_FIELDS)
export const REMOTE_DISPATCH_RECORD_COLUMNS = selectColumns(DISPATCH_FIELDS, 'record')

export const REMOTE_OWNED_QUESTION_COLUMNS = everyColumnOf<RemoteOwnedQuestionRow>()([
  'message_id',
  'conversation_id',
  'run_id',
  'environment_id',
  'dispatch_id',
  'taken_by',
  'awaiting',
  'ended'
])

const LINK_FIELDS = [
  'conversation_id',
  'run_id',
  'environment_id',
  'peer_fingerprint',
  'home_fingerprint',
  'pairing_revision',
  'peer_run_id',
  'server_name',
  'state',
  'cancel_key',
  'cancel_attempt',
  'cancel_retries',
  'cancel_retry_at',
  'last_imported_sequence',
  'last_error',
  'created_at'
] as const
export const REMOTE_RUN_LINK_COLUMNS = everyColumnOf<RemoteRunLinkRow>()(LINK_FIELDS)
export const REMOTE_RUN_LINK_LINK_COLUMNS = selectColumns(LINK_FIELDS, 'link')

export const PAIRED_SERVER_ASK_COLUMNS = everyColumnOf<PairedServerAskRow>()([
  'message_id',
  'conversation_id',
  'server_key',
  'environment_id',
  'root_session',
  'bot_id',
  'payload',
  'state',
  'created_at'
])
