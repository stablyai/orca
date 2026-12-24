import { retainLeadTimestamp } from '../../../shared/agent-hook-listener/transcript-poll-policy'
import type { ProgramStatusFacet } from '../../../shared/program-status/facet'
import type { RowAgentIdentity } from '../identity/pane-agent-identities'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { PersistedAgentExitEvidence } from './agent-exit-evidence'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentStatusClearIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusObservation } from '../../../shared/agent-status/contracts/agent-status-observation'
import type { AgentKind } from '../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { LegacyPaneKeyAliasEntry } from '../../../shared/orca-profiles/persisted-state-types'
import type { CodexRemoteRosterAuthority } from '../../../shared/agent-hook-listener/providers/codex/codex-state'
import type { AgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentProcessIdentity } from '../../../shared/agent-status/process/agent-process-presence'

export type HookServerStartOptions = {
  env?: string
  userDataPath?: string
  endpointNamespace?: string
  statusHooksEnabled?: boolean
  allowLocalHook?: (agent: AgentHookSource | 'openclaude', paneKey?: string) => boolean
  hookPaneAgent?: (paneKey: string) => 'claude' | 'openclaude' | undefined
  /** Set only while a new profile awaits its first CLI hook; hears the pane of each live local status row applied. */
  firstLocalHook?: (paneKey: string, agent?: AgentHookWriteTarget) => void
  /** Restore state but accept no agent until `openHeldIngress`: an update candidate must not take work before its cutover commits. */
  holdIngress?: boolean
}

export type AgentStatusDispositionEvent = {
  source?: AgentHookSource
  /** Distinguish absent legacy source from unknown or malformed wire values. */
  rawSource?: unknown
  hookEventName?: string
  isReplay?: boolean
  hasExplicitPrompt?: boolean
  /** A new native turn id opened a turn ahead of its prompt event. */
  opensTurn?: boolean
  launchToken?: string
  /** Host/workspace provenance matched internally to a retained authority commitment. */
  retainedLaunchTokenHash?: string
  /** Foreground argv proves a fresh agent command. */
  processNewTurn?: boolean
  /** Local hook sender process, checked against this host's cached pane-root verdict. */
  localProcess?: AgentProcessIdentity
  /** Execution host proved the sender is this pane's live foreground root agent process. */
  processRooted?: boolean
  /** This host could not read what binds the sender to its pane (e.g. on Windows), so a live SessionStart cannot prove root. */
  rootEvidenceUnavailable?: boolean
  /** Defers lifting a non-foreign restart fence until downstream admission commits the status row. */
  onDeferTokenlessFenceLift?: (lift: () => void) => void
}

/** Ingest-only fields, stripped before the row is stored. */
export type IncomingAgentHookEvent = AgentHookEventPayload & {
  authorityRestartId?: string
  codexRosterAuthority?: CodexRemoteRosterAuthority
  /** The relay echoed this link's current binding for the pane on the owner it proved. */
  rooted?: true
  /** Lifts a deferred tokenless restart fence once status admission commits the row. */
  liftRestartTokenFence?: () => void
  /** Guest-clock age of a spooled relay event handed over on attach. */
  spooledAgeMs?: number
}

export type EnrichedAgentHookEventPayload = AgentHookEventPayload & {
  paneSleep?: { ptyId: string; incarnationId?: string }
  /** Live acknowledgement of the matching renderer retirement; never cached. */
  authorityRestartId?: string
  receivedAt: number
  /** Persisted evidence age survives replay; absent values fall back to receivedAt, which tracks delivery order. */
  evidenceObservedAt?: number
  stateStartedAt: number
  /** Server-stamped main-agent turn start; absent until a live boundary establishes it. */
  turnStartedAt?: number
  /** Runtime provenance and ordering, including hook/OSC precedence. */
  observation?: AgentStatusObservation
  /** Hydrated work remains unconfirmed until reconciled; this marker is never persisted. */
  restoredUnconfirmed?: true
  /** User-hidden resume identity retained solely for destructive liveness checks. */
  retainedForLiveness?: true
  /** OSC 7501 facet stitched at publication, never persisted. */
  programStatus?: ProgramStatusFacet
  /** Facet-only publication; state readers must not infer a transition. */
  programStatusOnly?: true
  /** A settled agent id republished to window readers; never a transition or hook event. */
  identityOnly?: true
  /** The conversation's terminal agent id on this host, named when the row's provider key
   *  changed; publication copies it. Never persisted. */
  agentIdentity?: RowAgentIdentity
  /** The lead's full final reply for the turn `leadTurnKey` names; main-process only, never persisted or published. */
  acceptedReply?: { text: string; leadTurnKey: number }
}

/** A row this server stamped; tracker callbacks see only the shared payload type. */
export function isServerRow(row: AgentHookEventPayload): row is EnrichedAgentHookEventPayload {
  return (
    'receivedAt' in row &&
    typeof row.receivedAt === 'number' &&
    'stateStartedAt' in row &&
    typeof row.stateStartedAt === 'number'
  )
}

// Persist non-agent work too: mainAgent cannot describe shell/cron/notification work that affects hydration.
export type PersistedAgentHookEventPayload = Omit<
  EnrichedAgentHookEventPayload,
  | 'authorityRestartId'
  | 'statusAdmissionSession'
  | 'continuesOwnerSession'
  | 'continuesFromSession'
  | 'launchToken'
  | 'hostTurnRevision'
  | 'promptInteractionKey'
  | 'programStatus'
  | 'programStatusOnly'
  | 'restoredUnconfirmed'
  | 'relaunched'
  // Authority IDs and revision counters belong to the runtime that issued them.
  | 'observation'
  // Terminal handles belong to one runtime.
  | 'terminalHandle'
  | 'acceptedReply'
  | 'replyCandidate'
> & {
  turnBootId?: string
  launchTokenHash?: string
}

export type PersistedAgentHookAuthorityCommitment = {
  paneKey: string
  launchTokenHash: string
  connectionId: string | null
  tabId?: string
  worktreeId?: string
  observedAt: number
}

export type AgentHookStatusChangeEntry = {
  paneKey: string
  state: AgentStatusState
  receivedAt: number
  observedInCurrentRuntime: boolean
}

export type AgentHookStatusFreshnessObservation = AgentHookStatusChangeEntry & {
  worktreeId?: string
  terminalHandle?: string
}

export type AgentHookProviderSessionIdentity = {
  paneKey: string
  sessionId: string
  transcriptPath?: string
  worktreeId?: string
}

export type AgentHookAuthorityEvidence = Readonly<{
  paneKey: string
  launchTokenHash: string
  connectionId: string | null
  tabId?: string
  worktreeId?: string
  observedAt: number
}>

export type AgentHookAuthorityAttestation = Readonly<{
  paneKey: string
  source: 'current_hook' | 'hydrated_commitment'
}>

export type StatusChangeListener = (statuses: AgentHookStatusChangeEntry[]) => void
export type StatusFreshnessListener = (status: AgentHookStatusFreshnessObservation) => void
export type ProviderSessionChangeListener = (
  providerSessions: AgentHookProviderSessionIdentity[]
) => void
export type AgentHookStatusRowIdentity = {
  providerSession?: EnrichedAgentHookEventPayload['providerSession']
  agentType?: EnrichedAgentHookEventPayload['payload']['agentType']
  paneKey: string
  worktreeId?: string
  terminalHandle?: string
}
export type AgentHookStatusRowMutation = {
  before: AgentHookStatusRowIdentity | null
  after: AgentHookStatusRowIdentity | null
}
export type StatusRowMutationListener = (mutation: AgentHookStatusRowMutation) => void
export type PaneStatusClearListener = (clear: AgentStatusClearIpcPayload) => void
export type StatusDropListener = (paneKey: string) => void
export type PaneKeyAliasPersistenceListener = (entries: LegacyPaneKeyAliasEntry[]) => void

export type PaneKeyAliasEntry = {
  stablePaneKey: string
  ptyId: string | null
  updatedAt: number
  authorityVerified: boolean
}
export type RetiredPaneAlias = { physicalPaneKey: string; entry: PaneKeyAliasEntry }
/** What one retirement fenced, so a re-attach can lift exactly that set and no more. */
export type RetiredPaneFence = {
  paneKeys: readonly string[]
  aliases: readonly RetiredPaneAlias[]
  closed?: true
  retirementIdsByPaneKey: Record<string, string>
}

export type LastStatusFile = {
  version: number
  entries: Record<string, PersistedAgentHookEventPayload>
  authorityCommitments?: Record<string, PersistedAgentHookAuthorityCommitment>
  /** Proven agent exits whose rows were reconciled away; absent from older files. */
  agentExits?: PersistedAgentExitEvidence[]
}

export type AgentPromptSentDedupeEntry = {
  agentKind: AgentKind
  promptHash: string
  promptInteractionKey?: string
}

export type NormalizedLocalHook = {
  event: AgentHookEventPayload | null
  onAccepted?: () => void
  /** A Stop without its text whose transcript normalize skipped; read it off the event loop. */
  stopTranscriptPath?: string
  /** A Droid Stop's transcript, read off the event loop for the turn verdict Droid appends after it. */
  droidVerdictTranscriptPath?: string
}

export type ServerStatusLineListener = ((event: ClaudeStatusLineRateLimits) => void) | null
export type ServerAgentStatusListener = ((payload: EnrichedAgentHookEventPayload) => void) | null

export function stampReplayedHookTimestamp(
  incoming: IncomingAgentHookEvent,
  receivedAt: number | undefined,
  previous?: AgentHookEventPayload
): IncomingAgentHookEvent {
  const mainAgent = incoming.payload.mainAgent
  if (
    !incoming.isReplay ||
    !receivedAt ||
    !Number.isFinite(receivedAt) ||
    receivedAt <= 0 ||
    !mainAgent
  ) {
    return incoming
  }
  if (
    incoming.toolAgentId ||
    incoming.hookEventName?.startsWith('Subagent') ||
    incoming.teammateName
  ) {
    return retainLeadTimestamp(incoming, previous)
  }
  return {
    ...incoming,
    payload: { ...incoming.payload, mainAgent: { ...mainAgent, stateStartedAt: receivedAt } }
  }
}
