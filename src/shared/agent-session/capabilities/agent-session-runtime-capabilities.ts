import { AGENT_SESSION_ATTENTION_RUNTIME_CAPABILITIES } from '../view/agent-session-attention-capabilities'
import { AGENT_SESSION_ATTACHMENT_STREAM_CAPABILITY } from '../agent-session-attachment-upload-stream'
import { AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY } from '../background-tasks/agent-session-background-task-finished-runs-capability'
import { AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY } from '../background-tasks/agent-session-background-task-child-views-capability'
import {
  AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY
} from '../lifecycle/stopping/agent-session-continue-interrupted-capability'
import { AGENT_SESSION_CREATE_RUNTIME_CAPABILITIES } from '../lifecycle/operations/agent-session-create-capabilities'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../requests/agent-session-current-requests-capability'
import { AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY } from '../options/permissions/agent-session-permission-modes-capability'
import { AGENT_SESSION_RESUME_RUNTIME_CAPABILITIES } from '../lifecycle/resume/agent-session-resume-runtime-capabilities'
import { AGENT_SESSION_STOP_RUNTIME_CAPABILITIES } from '../lifecycle/stopping/agent-session-stop-capabilities'
import { AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY } from '../lifecycle/stopping/agent-session-workspace-sleep'
import { STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES } from './structured-agent-session-surface-capabilities'
import { isAgentSessionProviderSwitchReleased } from '../lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  AGENT_SESSION_DELETE_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY
} from '../chat-deletion/orca-chat-delete'

export const AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY =
  'agent-session.session-boundary.v1' as const
export const AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY =
  'agent-session.host-authority.v1' as const
export const AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY =
  'agent-session.create-options.v1' as const
// Older launch schemas reject unknown fields; advertise before clients send keyboard support.
export const AGENT_SESSION_KEYBOARD_RUNTIME_CAPABILITY = 'agent-session.keyboard.v1' as const
// Older launch schemas reject unknown fields; advertise before clients send terminal theme params.
export const AGENT_SESSION_THEME_PARAMS_RUNTIME_CAPABILITY =
  'agent-session.theme-params.v1' as const
// Strict older launch schemas cannot accept a section's transient trust owner.
export const AGENT_SESSION_TRUST_WORKTREE_RUNTIME_CAPABILITY =
  'agent-session.trust-worktree.v1' as const
// Older find schemas reject the field, and their counts must match the client's highlights.
export const AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY =
  'agent-session.find-search-variants.v1' as const
export const AGENT_SESSION_FIND_TURKISH_I_RUNTIME_CAPABILITY =
  'agent-session.find-turkish-i.v1' as const
export const AGENT_SESSION_OMP_RESUME_PATH_RUNTIME_CAPABILITY =
  'agent-session.omp-resume-path.v1' as const
// Gate journal/lifecycle/destructive tab mutations by client capability. Mobile may receive metadata-only placeholders for these non-PTY sessions.
export const STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY = 'agent-session.structured.v1' as const
// Older hosts advertised structured.v1 while gating on their setting. This capability gives clients per-launch mode choice; legacy clients use createSupport, which retains the host setting.
export const STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY =
  'agent-session.structured.client-launch-mode.v1' as const
// Capable clients understand durable pending replies and skip bounded host settlement observation; older clients render uncertainty.
export const AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY =
  'agent-session.pending-send-result.v1' as const
// Early acceptance requires clients to display later rejection. Hold legacy replies until handover/rejection; remove only after supported desktop/mobile clients render rejected messages in place.
export const AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY =
  'agent-session.accepted-send.v1' as const
// Capable hosts answer resend IDs from the record before other refusals; only returned answers
// prove anything, never throws (even refusals). operation_unknown + outcomeUnknown/resultLost
// means retry the same ID; rewindUnconfirmed means settled with no write. operation_expired needs
// transcript inspection; operation_conflict/messageIdReused/sessionNotAttached prove no outcome.
// Other refusals prove no recorded/in-flight message, but resending that ID could still run it:
// after returning text to the user, never resend the old ID. Older hosts provide none of these guarantees.
export const AGENT_SESSION_SEND_ANSWERS_PROOF_RUNTIME_CAPABILITY =
  'agent-session.send-answers-proof.v1' as const
// Older hosts reject delivery; older clients cannot render queued replies. Gate queue-if-active,
// its setting and chords, but never kept-draft lists/actions. v2, not v1: released clients that
// read v1 (desktop 1.4.219+, native phone builds) carry an unfinished queue UI, so they never see
// this and keep sending immediately. The Codex steer paths it hands cards to are pinned in
// codex-structured-turn-steer.test.ts.
// Hand-offs link via submission.queuedMessageId, never equal draft/submission IDs. queuePause
// holds every card until queuedMessagesResume or a later turn starts. nextQueuedMessageId names
// the next eligible card; null/missing means none. Per-card holds: send_failed conversion or kept.
export const AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY =
  'agent-session.queued-messages.v2' as const
export const AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY = 'agent-session.queue-batch.v1' as const
export const AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY =
  'agent-session.queue-batch-live.v1' as const
// Advertise in-place update/edit holds separately from mid-turn queueing: kept/mail cards remain editable while queueing is off. Never fall back to copy/delete.
export const AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY =
  'agent-session.queued-message-edit.v1' as const
// Strict update params accept skills only when advertised; omission keeps legacy editing.
export const AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY =
  'agent-session.queued-message-skills-edit.v1' as const
// Strict send params accept the reviewed draft's fingerprint only when advertised; otherwise Send names the card alone.
export const AGENT_SESSION_QUEUED_MESSAGE_SEND_FINGERPRINT_RUNTIME_CAPABILITY =
  'agent-session.queued-message-send-fingerprint.v1' as const
// Strict delete params accept the replaced draft's fingerprint only when advertised; otherwise Delete names the card alone.
export const AGENT_SESSION_QUEUED_MESSAGE_DELETE_FINGERPRINT_RUNTIME_CAPABILITY =
  'agent-session.queued-message-delete-fingerprint.v1' as const

export const AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY =
  'agent-session.queued-message-reorder.v1' as const
// Strict update params accept images only when advertised; otherwise Save edits text alone.
export const AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY =
  'agent-session.queued-message-image-edit.v1' as const
// Publish image cards only to capable readers that preserve images on edit; older copy/delete editing would lose them.
export const AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY =
  'agent-session.queued-image-cards.v1' as const
// Strict conversationCommand rejects unknown delivery. Offer queued /compact only with this and queued-messages.v2; its card is the sole waiting surface.
export const AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY =
  'agent-session.queued-commands.v1' as const
// Gate Claude journal/lifecycle independently of Codex for paired clients.
export const CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY =
  'agent-session.structured.claude.v1' as const
// Probe additive conversationOutline before calling; older hosts keep loaded-message rails instead of method_not_found.
export const AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY =
  'agent-session.conversation-outline.v1' as const
export const AGENT_SESSION_CONTINUATION_CONTEXT_RUNTIME_CAPABILITY =
  'agent-session.continuation-context.v1' as const
// Probe additive item reads before offering full output; older hosts retain only heads.
export const AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY = 'agent-session.item-detail.v1' as const
// Probe before asking whether a send is recorded; older hosts answer only through the history pages a client loaded.
export const AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY =
  'agent-session.send-recorded.v1' as const
// Strict older hosts reject `closeIfAbsent` on agentSession.sendRecorded.
export const AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY =
  'agent-session.close-lost-send.v1' as const
// The RPC is registered unconditionally; per-session rewind support is a separate check.
export const AGENT_SESSION_REWIND_RUNTIME_CAPABILITY = 'agent-session.rewind.v1' as const
// Why: the rewind UI relies on the next send settling an in-doubt rewind, even with the agent up.
export const AGENT_SESSION_REWIND_RECOVERY_CAPABILITY = 'agent-session.rewind-recovery.v1' as const
// Why: strict older hosts reject `restoreFiles` on agentSession.rewind and lack agentSession.rewindCheckpoint.
export const AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY =
  'agent-session.rewind-files.v1' as const
// Why: older hosts accept a rewind to a `/compact` message but keep its compaction.
export const AGENT_SESSION_REWIND_COMPACTION_RUNTIME_CAPABILITY =
  'agent-session.rewind-compaction.v1' as const
// Why: hosts before this advertise rewind.v1 but refuse agentSession.rewind from a phone.
export const AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY =
  'agent-session.rewind.phone.v1' as const
// Hosts before this refuse a phone's restart-offer reads and its Resume all.
export const AGENT_SESSION_PHONE_RESTART_RESUME_RUNTIME_CAPABILITY =
  'agent-session.restart-resume.phone.v1' as const
// Readers must understand a monitoring roster with no available stop control.
// Downgrade turn items to legacy status rows for incapable clients; remove only after every supported release understands turn items.
export const AGENT_SESSION_TURN_ITEM_CAPABILITY = 'agent-session.turn-item.v1' as const
/** The client retires acknowledged echoes even when a catch-up snapshot skips their rows. */
export const AGENT_SESSION_SNAPSHOT_CATCH_UP_CLIENT_CAPABILITY =
  'agent-session.snapshot-catch-up.v1' as const
export const AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY =
  'agent-session.background-task-stop.v1' as const
// Question-answer params are strict: older hosts need packed optionId instead of structured answers.
export const AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY =
  'agent-session.question-answers.v1' as const
// Question answers may carry files (answers[].attachments); older hosts' strict params refuse them.
export const AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY =
  'agent-session.question-answer-attachments.v1' as const
// Paired attachments belong on the server; refuse unsupported servers instead of passing local machine paths.
export const AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY = 'agent-session.attachments.v1' as const
// Host queues bounded in-order uploadAppend chunks so clients can pipeline chunks per file.
export const AGENT_SESSION_ATTACHMENT_PIPELINED_UPLOAD_RUNTIME_CAPABILITY =
  'agent-session.attachment-pipelined-upload.v1' as const
// Why: hosts before this advertise attachments.v1 but refuse the upload methods from a phone.
export const AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY =
  'agent-session.attachments.phone.v1' as const
export const AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY =
  'agent-session.phone-image-retry.v1' as const
// Why: hosts before this report goals in options but refuse agentSession.threadGoal from a phone.
export const AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY =
  'agent-session.thread-goal.phone.v1' as const
// The host answers agentSession.mcp, from desktops and phones alike.
export const AGENT_SESSION_MCP_RUNTIME_CAPABILITY = 'agent-session.mcp.v1' as const
// Why: hosts before this report accountUsage in options but refuse agentSession.accountUsage from a phone.
export const AGENT_SESSION_PHONE_ACCOUNT_USAGE_RUNTIME_CAPABILITY =
  'agent-session.account-usage.phone.v1' as const
// Why: hosts before this advertise usage-limit auto-continue but refuse its cancel from a phone.
export const AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_CANCEL_RUNTIME_CAPABILITY =
  'agent-session.usage-limit-auto-continue.phone-cancel.v1' as const
// Why: hosts before this advertise phone-cancel.v1 but refuse resumeUsageLimitContinue from a phone.
export const AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY =
  'agent-session.usage-limit-auto-continue.phone-resume.v1' as const
// The host saves Skip on an async question card for every device; older hosts hide it per screen.
export const AGENT_SESSION_SKIP_ASYNC_QUESTIONS_RUNTIME_CAPABILITY =
  'agent-session.skip-async-questions.v1' as const
export const AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY =
  'native-chat.text-attachment-read.v1' as const
// Readers must explicitly honor stoppable:false on live child rows. The Stop capability alone predates this field and cannot prove safe rendering.
export const AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY =
  'agent-session.background-task-row-stop.v1' as const
// Strict subscribe params refuse `capabilities` on older hosts; a client sends it only when advertised.
export const AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY = 'agent-session.text-append.v1' as const
// Why: a saved restore into a new tab names the pane that ran it; older hosts' strict schema rejects it.
export const AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY =
  'agent-session.restore-source-pane.v1' as const
// Hosts with only text-append.v1 drop `toolOutputAppend`; a reader tracking tool bases could evict a reply base they hold.
export const AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY =
  'agent-session.tool-output-append.v1' as const

// The host takes `capabilities.promptSuggestions` on subscribe; older hosts' params predate it.
export const AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY =
  'agent-session.prompt-suggestions.v1' as const

// The host takes `capabilities.liveTextViewer` and `shown` on subscribe, and `agentSession.liveTextShown`;
// it sends live text only to a viewer that says it is shown. Older hosts' params predate both.
export const AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY =
  'agent-session.live-text-viewer.v1' as const

// agentSession.subscribe installs the structured host itself, so phones need not await no-op agentSession.hold first.
export const AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY =
  'agent-session.subscribe-installs-host.v1' as const

// The host appends CI result lines to chats that opened or pushed to a PR; older hosts write none.
export const AGENT_SESSION_PR_EVENTS_RUNTIME_CAPABILITY = 'agent-session.pr-events.v1' as const

// The host takes targetSelection on agentSession.send. v1 named the removed agentSession.switchProvider RPC; never advertise it.
export const AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY = 'agent-session.switch-provider.v2' as const

// The host persists a passive staged next-turn target via agentSession.setTargetSelection and mirrors it on status summaries.
export const AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY =
  'agent-session.staged-target-selection.v1' as const

// Older hosts reject confirmation metadata on agentSession.setTargetSelection.
export const AGENT_SESSION_CONFIRMED_HOME_SWITCH_CAPABILITY =
  'agent-session.confirmed-home-switch.v1' as const

export const AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY =
  'agent-session.picked-agent-commands.v1' as const

// A computer that says it gives and takes chats and bots. Not listed below until moving is switched on.
export const CHAT_MOVE_RUNTIME_CAPABILITY = 'chat.move.v1' as const

// Older runtimes accept chat.move.v1 without chatMove.step action: 'copy'.
export const CHAT_MOVE_COPY_RUNTIME_CAPABILITY = 'chat.move.copy.v1' as const

// Individual client flags must not retain the unused host capability aggregate.
export const AGENT_SESSION_RUNTIME_CAPABILITIES = /* @__PURE__ */ (() =>
  [
    AGENT_SESSION_RESTORE_SOURCE_PANE_RUNTIME_CAPABILITY,
    AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY,
    ...AGENT_SESSION_STOP_RUNTIME_CAPABILITIES,
    ...AGENT_SESSION_CREATE_RUNTIME_CAPABILITIES,
    AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
    AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY,
    AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY,
    AGENT_SESSION_OMP_RESUME_PATH_RUNTIME_CAPABILITY,
    AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_FIND_TURKISH_I_RUNTIME_CAPABILITY,
    AGENT_SESSION_KEYBOARD_RUNTIME_CAPABILITY,
    AGENT_SESSION_THEME_PARAMS_RUNTIME_CAPABILITY,
    AGENT_SESSION_TRUST_WORKTREE_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
    AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
    // The host side: it accepts a send before any agent has it, and a Stop with no writer before a
    // turn starts, so a client may gate on either.
    AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
    AGENT_SESSION_SEND_ANSWERS_PROOF_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_SEND_FINGERPRINT_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUED_MESSAGE_DELETE_FINGERPRINT_RUNTIME_CAPABILITY,
    AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY,
    AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY,
    ...STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES,
    ...AGENT_SESSION_ATTENTION_RUNTIME_CAPABILITIES,
    AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY,
    AGENT_SESSION_DELETE_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY,
    AGENT_SESSION_REWIND_RUNTIME_CAPABILITY,
    AGENT_SESSION_REWIND_RECOVERY_CAPABILITY,
    AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY,
    AGENT_SESSION_REWIND_COMPACTION_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_RESTART_RESUME_RUNTIME_CAPABILITY,
    AGENT_SESSION_CONVERSATION_OUTLINE_RUNTIME_CAPABILITY,
    AGENT_SESSION_CONTINUATION_CONTEXT_RUNTIME_CAPABILITY,
    AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY,
    AGENT_SESSION_SEND_RECORDED_RUNTIME_CAPABILITY,
    AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY,
    AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
    AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_ATTACHMENT_PIPELINED_UPLOAD_RUNTIME_CAPABILITY,
    AGENT_SESSION_ATTACHMENT_STREAM_CAPABILITY,
    AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY,
    AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY,
    AGENT_SESSION_MCP_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_ACCOUNT_USAGE_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_CANCEL_RUNTIME_CAPABILITY,
    AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY,
    AGENT_SESSION_SKIP_ASYNC_QUESTIONS_RUNTIME_CAPABILITY,
    AGENT_SESSION_TURN_ITEM_CAPABILITY,
    AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
    AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY,
    AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY,
    AGENT_SESSION_PR_EVENTS_RUNTIME_CAPABILITY,
    AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
    AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY,
    AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY,
    AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY,
    AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
    CHAT_MOVE_COPY_RUNTIME_CAPABILITY,
    ...(isAgentSessionProviderSwitchReleased()
      ? [
          AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
          AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
          AGENT_SESSION_CONFIRMED_HOME_SWITCH_CAPABILITY,
          AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY
        ]
      : []),
    ...AGENT_SESSION_RESUME_RUNTIME_CAPABILITIES
  ] as const)()
