import type {
  AgentProcessIdentity,
  AgentProcessPresence
} from '../agent-status/process/agent-process-presence'
import type {
  ParsedAgentStatusPayload,
  TurnEndDisposition
} from '../agent-status/contracts/agent-status-types'
import type { AgentHookSource } from './transport/agent-hook-relay'
import type { AgentProviderSessionMetadata } from '../agent-session/lifecycle/agent-session-resume'
import type { ClaudeSettledRequest } from './claude-settled-permission-requests'

/** Execution-host turn record, saved with rows but private; turnEndedAt is the public fact. */
export type HostTurnRecord = {
  /** The provider session the turn keys belong to; another session starts a new record. */
  owner: string
  currentTurnKey: string
  completed?: { turnKey: string; endedAt: number }
}

export type AgentHookEventPayload = {
  paneKey: string
  agentPresence?: AgentProcessPresence
  /** Authenticated hook route that produced this event. */
  source?: AgentHookSource
  /** Who runs the conversation: a server that outlives the pane (tmux, an OpenCode attach) is
   *  shared; it follows the conversation's binding, and only shared survives a restart. */
  executionHost?: 'pane-owned' | 'shared' | 'unverifiable'
  /** What the pane held before its client attached to a shared host's conversation: restored when
   *  that client ends. Follows the binding like executionHost; host-only, never published. */
  attachedFrom?: Pick<AgentHookEventPayload, 'providerSession' | 'agentPresence'>
  /** Ephemeral Orca launch identity stamped into the PTY env for this process. */
  launchToken?: string
  /** Host-minted live turn revision for guarded interrupt commands; never persisted. */
  hostTurnRevision?: string
  tabId?: string
  worktreeId?: string
  /** ingestRemote alone stamps mux identity; reject in-flight events from superseded SSH connections. */
  connectionId: string | null
  /** Direct prompt evidence; excludes cached text inherited from earlier events. */
  hasExplicitPrompt?: boolean
  /** The emitted nonterminal state is backed only by child state restored from disk. */
  restoredUnconfirmed?: true
  /** Orca started a new process for this restored conversation, so its open turn died with the old one; in-process only. */
  relaunched?: true
  /** Distinguish duplicate delivery from same-text reruns when provider evidence permits. */
  promptInteractionKey?: string
  /** Raw agent hook event name, used by main-process transition guards. */
  hookEventName?: string
  /** A Codex Stop with an explicit null rollout and no preceding turn on this listener. */
  unboundCodexStop?: true
  /** The agent's end hook named a user's quit, so its conversation ended too; in-process only. */
  endedByUser?: true
  /** Provider-owned turn identity (Claude UUID or opaque Grok prompt id). */
  providerPromptId?: string
  /** This row belongs to an observed Grok prompt boundary even when its opaque id is absent. */
  grokPromptBoundary?: true
  /** Active Claude compact generation, keyed by provider prompt identity. */
  compactTrigger?: 'manual' | 'auto'
  /** Claude tool-use identifier when the hook source exposes one. */
  toolUseId?: string
  /** True when a PermissionRequest without tool_use_id matches an open or ended plugin call. */
  pluginOriginToolRequest?: true
  /** Requests a relay saw end, sent only beside a replayed row; never stored on a status row. */
  claudeSettledRequests?: readonly ClaudeSettledRequest[]
  /** Claude agent/subagent identifier when the hook source exposes one. */
  toolAgentId?: string
  /** Claude teammate name carried by TeammateIdle. */
  teammateName?: string
  /** Agent/subagent type from the source hook payload, when present. */
  toolAgentType?: string
  /** Provider-owned conversation/session id needed to resume a sleeping agent. */
  providerSession?: AgentProviderSessionMetadata
  /** In-process status correlation only; never a new locator, persisted field or relay field. */
  statusAdmissionSession?: string
  /** Explicit same-process session continuation (Claude /clear or /resume); stripped before storage or replay. */
  continuesOwnerSession?: true
  /** Session id replaced by that continuation; stripped before storage or replay. */
  continuesFromSession?: string
  /** Session identity update with no turn-state transition; refreshes durable resume metadata without a fake status row. */
  providerSessionOnly?: boolean
  /** A relay had no row for this Pi change, so the client applies it to its own; never stored. */
  restatesClientRow?: true
  /** True when this event is a relay cache replay rather than a live hook. */
  isReplay?: boolean
  /** Execution host mints this end time; relays forward and result retries restate it. */
  turnEndedAt?: number
  /** How the host identified that end (agent-hook-turn-end-timing.ts); forwarded and restated with it. */
  turnEndDisposition?: TurnEndDisposition
  /** Verified stop_hook_active reentry after a blocking Stop hook; in-process only. */
  stopHookActive?: true
  /** Provider turn identity folded into hostTurn; never stored or sent directly. */
  nativeTurnKey?: string
  /** A live main-agent event that opens a provider turn by its new native id, ahead of the turn's prompt event. */
  opensTurn?: true
  /** Saved host-private turn record; snapshot/IPC/relay allow-lists exclude it. */
  hostTurn?: HostTurnRecord
  /** Claude live work the child list does not show (a shell, a cron, an owed task notification); rejects false input-based interrupts. */
  claudeRunningNonAgentTask?: boolean
  /** Host-held structured session: owned while its provider child runs here, held afterward. Never persisted. */
  structuredHost?: StructuredHostStatus
  /** Rejoin moved pane rows by runtime terminal handle; never persist beyond its issuing runtime. */
  terminalHandle?: string
  /** Full reply text this hook carried; main's ingest consumes it and never stores, relays or persists it. */
  replyCandidate?: string
  /** Execution-host clock retained for age-preserving projection replay; never sent verbatim. */
  hostEvidenceObservedAt?: number
  payload: ParsedAgentStatusPayload
}

export type StructuredHostStatus = 'held' | 'owned'
export type ToolSnapshot = {
  toolName?: string
  toolInput?: string
  /** Full question input for its own event only; never inherited into later cards. */
  interactivePrompt?: string
  hasToolUpdate?: boolean
  hasToolInputField?: boolean
  lastAssistantMessage?: string
  /** Tool output remains visible in status cards but must not render as assistant prose in chat. */
  lastAssistantMessageIsToolOutput?: boolean
  clearLastAssistantMessage?: boolean
}

/** Work agy runs beside the parent turn; see HookListenerState.antigravityChildWorkByPaneKey. */
export type AntigravityChildWork = {
  subagentParent?: string
  /** True when subagentParent came only from a child's parentConversationId without a known root. */
  subagentParentProvisional?: boolean
  commands?: Set<string>
  /** Subagent conversations whose latest hook was not a fully idle Stop. */
  openSubagents?: Set<string>
  /** When a subagent last sent a fully idle Stop after the parent's latest event; agy may then end with no parent Stop. */
  helpersIdleAt?: number
  /** Parent turn called swarm_wait without error; the Stop it triggers parks the turn rather than finishing it. */
  swarmWaitParked?: boolean
  /** Child conversations whose current turn called swarm_wait without error; their parking Stop does not open helpersIdleAt. */
  swarmWaitParkedChildren?: Set<string>
  /** Open feedback tool calls (`ask_question` / `ask_permission`) awaiting their own PostToolUse. */
  openFeedbackTools?: Map<string, { toolName: string; stepIdx?: number; toolInput?: string }>
  /** The replaced row under which this fresh child work started. */
  replacedStatus?: AgentHookEventPayload
  replacedProcess?: AgentProcessIdentity
}
