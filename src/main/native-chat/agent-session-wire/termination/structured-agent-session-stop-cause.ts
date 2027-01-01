import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionAcquireReason } from '../delivery/structured-agent-session-input-admission'

/** Stop causes persist as event reasons; other child-end causes remain memory-only. */
export type StructuredAgentSessionChildEndCause =
  | 'user-stop'
  | 'user-close'
  | 'context-clear'
  | 'host-stop'
  | 'exit'
  | 'attach-failed'
  | 'evict'

/** Persisted JournalStopEvent reasons; never rename arms. */
export type StructuredAgentSessionStopCause = Extract<
  StructuredAgentSessionChildEndCause,
  'user-stop' | 'user-close' | 'context-clear' | 'host-stop' | 'evict'
>

/** Which path asked for an 'evict'. Only logged: never persisted, shown or used for decisions. */
export type StructuredAgentSessionEvictedBy =
  | 'idle-sweep'
  | 'idle-release'
  | 'outside-history-refresh'
  | 'outgrown-agent'
  | `input-${StructuredAgentSessionAcquireReason}`
  | 'agent-switch'
  | 'rewind'
  | 'stop-all'
  | `host-${AgentSessionResumeTrigger}`
  | 'tab-close'
  | 'managed-agent-stop'
  | 'chat-delete'
  | 'workspace-removal'
  | 'bot-folder-move'
  | 'bot-chat-replaced'
  | 'bot-chat-finished'
  | 'bot-chat-close-requested'
  | 'bot-chat-orphaned'
  | 'bot-take-over-refused'
  | 'bot-request-refused'
  | 'bot-handover-failed'
  | 'bot-group-member-close'
  | 'bot-group-home-move'
  | 'worker-stop'
  | 'worker-release'
  | 'worker-start-failed'
  | 'worker-restart-cut'
