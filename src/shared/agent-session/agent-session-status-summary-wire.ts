// Status feed wire types for structured agent sessions (re-exported from agent-session-wire.ts).
import type { AgentSessionForkNaming } from './conversation-naming/agent-session-fork-name'
import type { AgentSessionUsageLimitContinue } from './lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { AgentSessionBackgroundTask } from './background-tasks/agent-session-background-task-wire'
import type { AgentSessionRewindReason } from './lifecycle/rewind/agent-session-rewind-reasons'
import type { AgentChildWorkView } from '../agent-status/child-work/agent-status-child-work-view'
import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
import type { AgentSessionRecord } from './lifecycle/agent-session-record'
import type { AgentProviderSessionMetadata } from './lifecycle/agent-session-resume'
import type { AgentSessionStatusPermissionFields } from './options/permissions/agent-session-status-permission-fields'
import type { StructuredAgentSessionTargetSelection } from './requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionProjectedStatus } from './view/structured-agent-session-projection'

/** An open async question: its row, which Skip names, and its text bounded like a status preview. */
export type AgentSessionAwaitedQuestion = {
  itemId: string
  text: string
  /** Set when the row asks one single-pick question with options (connectors show buttons). */
  singlePick?: true
  header?: string
  options?: { label: string; description?: string }[]
}

/** An open approval: the tool it asks to run and its command's first line, bounded like a status preview. */
export type AgentSessionAwaitedApproval = { tool: string; input?: string }

/** Host-projected list status avoids client transcript replay; older hosts lack this additive method. */
export type AgentSessionStatusSummary = {
  usageLimitContinue?: AgentSessionUsageLimitContinue
  rewindBlockedReason?: AgentSessionRewindReason
  sessionId: string
  workspaceId: string
  agent: AgentSessionRecord['provider']
  /** Null until the journal holds a persisted user or assistant message. */
  status: StructuredAgentSessionProjectedStatus | null
  /** Present only while this host has the provider child executing the session. */
  hostExecutionOwned?: true
  /** With `hostExecutionOwned`: whether that child has proven its start. `starting` is a
   *  published session whose provider has not yet answered startup; absent on older hosts. */
  hostExecutionPhase?: 'starting' | 'ready'
  /** This restart action's progress, derived by the live host and never persisted.
   *  Cleared when the action returns; absent on older hosts. */
  restartResume?: {
    phase: 'queued' | 'starting' | 'continued' | 'refused' | 'unconfirmed' | 'skipped'
  }
  /** Display only: the held usage-limit turn another saved account may take over. Never saved; older hosts omit it. */
  usageLimitSwitch?: { turnItemId: string }
  latestPrompt: string
  /** Provider model in force for the next turn; absent until the host has read the options. */
  model?: string
  /** Legacy host execution report; clients use the saved model for option invalidation. */
  reportedModel?: string
  /** The current child's provider fallback model; moving it makes clients re-read options. */
  fallbackModel?: string
  /** Live steering mode when negotiated dynamically (e.g. Hermes /steer); moving it makes clients re-read options. */
  steering?: 'inject' | 'queue'
  /** The chat's saved effort, Fast and speed picks, encoded; another device's pick moves them so a
   *  client re-reads options. Absent from older hosts. */
  effort?: string
  fastMode?: string
  serviceTier?: string
  /** Saved next-turn intent; moves clients' option stamps without a turn or model change. */
  interactionMode?: 'default' | 'plan'
  /** Passive next-turn agent pick staged on the record; inherited by non-composer wakes. Absent from older hosts. */
  stagedTargetSelection?: StructuredAgentSessionTargetSelection
  /** The tool the running turn is inside, else the last one it used. Absent unless `status`
   *  is 'working'. */
  toolName?: string
  toolInput?: string
  /** Preview of the newest assistant prose, so a settled row says what the agent said. */
  lastAssistantMessage?: string
  /** Latest request verdict only while idle; never carry it on running/blocked states. Absent or unknown arms mean unknown, never success. Published as mainAgent.outcome in agent status. */
  turnOutcome?: AgentTurnOutcome
  /** Host-derived, unpersisted Stop progress while working until its turn ends; clear a settled no-op Stop. Older hosts omit it and older clients ignore it. */
  stopping?: true
  /** The agent asked a question its turn does not wait on (Codex's async question), and the person
   *  has not answered it yet. Turn status is unchanged; only the lead state shows it. Older hosts omit it. */
  awaitsAnswer?: true
  /** The question `awaitsAnswer` waits on, so a client that has not loaded its row can still show
   *  it and Skip it. Older hosts omit it. */
  awaitsQuestion?: AgentSessionAwaitedQuestion
  /** The newest async question row the person skipped: clients hide it and every earlier question.
   *  Older hosts omit it, and their clients hide a skipped card on that screen only. */
  asyncQuestionsSkippedThrough?: string
  /** The first prompt waiting on the person, when it is an approval; set only while `status` is
   *  'attention'. Older hosts omit it. */
  awaitsApproval?: AgentSessionAwaitedApproval
  /** The first prompt waiting on the person, when it is a question its turn stops for (Claude's
   *  AskUserQuestion): its text on one line. Set only while `status` is 'attention'. Older hosts omit it. */
  awaitsBlockingQuestion?: { text: string }
  /** Every prompt waiting on the person is a question, none an approval; set only while `status`
   *  is 'attention'. Older hosts omit it, and their questions read as blocked. */
  attentionAsksOnlyQuestions?: true
  /** Optional live provider tasks let lists show children without journal subscriptions; derive from children when published. */
  backgroundTasks?: AgentSessionBackgroundTask[]
  /** Running/monitoring child views (decodeAgentChildWorkViews); finished children use background tasks only. Omit usage and per-tick freshness here; the background-task channel carries those ticks. Older hosts omit this. */
  children?: AgentChildWorkView[]
  providerSession?: AgentProviderSessionMetadata
  /** Retain the saved conversation name beyond tab closure; absent while unnamed or on older hosts. */
  conversationName?: string
  /** `'user'` once the user named the chat. Absent from older hosts. */
  conversationNameSource?: 'user'
  /** The chat's source, null when not a fork; current hosts always send it, making the naming
   *  fields authoritative even while unnamed. Older hosts omit it. */
  forkedFrom?: AgentSessionForkNaming | null
  /** Why the host could not name this chat, kept in memory only while the chat still has the
   *  name the failed run would have replaced. Absent from older hosts; older clients ignore it. */
  namingError?: AgentSessionNamingError
  /** The record's Sleep mark: the user's Sleep stopped this chat and nothing has been sent since.
   *  Absent from older hosts. */
  sleptAt?: number
  /** The chat runs a program the host already has, so it needs no Orca-installed runtime.
   *  Absent from older hosts. */
  hostProgram?: true
  /** The chat runs on the host program's own login, which the sign-in method saved in Orca
   *  doesn't change (an Antigravity chat on agy's own home). Absent from older hosts. */
  ownLogin?: true
  /** Host-path directory the session is held to regardless of its workspace's current directory
   *  (a floating chat's pinned folder). Absent means resolve the workspace id; older hosts omit it. */
  launchDirectory?: string
  /** Closing this chat's tab only hides it and leaves the agent running (a bot's home chat). Absent from older hosts. */
  keepRunningOnClose?: true
  updatedAt: number
  /** Date the lead status by its own lifecycle edge, never updatedAt (child rows change it). Missing/older-host dates leave readers tracking time themselves. */
  statusStartedAt?: number
} & AgentSessionStatusPermissionFields

/** `failedAt` dates the run, so a repeat failure with the same message still republishes. */
export type AgentSessionNamingError = {
  message: string
  failedAt: number
  /** Names Orca-authored copy; `message` stays English for older clients. */
  messageCode?: string
}

export type AgentSessionConversationName = {
  sessionId: string
  conversationName: string | null
  namingError?: AgentSessionNamingError
  /** The chat's agent, so an older fork can title itself from an unnamed source no longer open. */
  agent?: AgentSessionStatusSummary['agent']
} & Pick<AgentSessionStatusSummary, 'conversationNameSource' | 'forkedFrom'>

/** Retain projections after child eviction; idle remains idle. Tabs decide list membership, never this feed. */
export type AgentSessionStatusEvent =
  | {
      type: 'snapshot'
      sessions: AgentSessionStatusSummary[]
      namingActiveSessionIds?: string[]
      conversationNames?: AgentSessionConversationName[]
    }
  | { type: 'status'; session: AgentSessionStatusSummary }
  /** Deleted chats' sessions: readers drop their rows. Older hosts never send it; older readers
   *  ignore the unknown type and keep the rows until they reload. */
  | { type: 'removed'; sessionIds: string[] }
  | { type: 'end' }
