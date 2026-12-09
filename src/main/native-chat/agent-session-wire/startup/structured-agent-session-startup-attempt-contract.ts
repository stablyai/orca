// Adapter-reachable contract must remain free of host and Node-only process dependencies.

import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord,
  AgentSessionProcessIdentity
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export type BotSessionLaunchSnapshot = {
  botId: string
  provider: string
  appliedRevision: number
  hadExplicitBotLaunch: boolean
  ownedKeys: readonly string[]
  actualLaunched: Readonly<Record<string, string>>
}

/** The MCP servers and fixed bot launch seed a chat's agent launched with from Orca. */
export type StructuredAgentSessionLaunchTools = {
  /** Rereads the tools, so it also sees edits made outside Orca. */
  changed: (sessionId: string, inputId?: string) => Promise<boolean>
  /** No I/O: whether Orca itself changed or signed in to the tools since launch. */
  outdated: (sessionId: string, inputId?: string) => boolean
  /** The host-list servers the running chat got that Orca has since removed or changed. */
  hostChanges?: (sessionId: string) => Promise<ReadonlyMap<string, 'removed' | 'changed'>>
  /** Captures the bot-owned launch seed adopted by a real acquisition before spawn/publish. */
  captureBotLaunchSnapshot?: (
    record: Pick<AgentSessionRecord, 'provider' | 'location' | 'options' | 'botLaunchRevision'>,
    launchedOptions?: Readonly<Record<string, string>>
  ) => BotSessionLaunchSnapshot | undefined
  noteLaunched?: (
    sessionId: string,
    generation: string | null,
    snapshot: BotSessionLaunchSnapshot | undefined,
    startedFor?: string
  ) => void
  releaseLaunchGeneration?: (sessionId: string, generation: string | null) => void
}

/** Absolute registration-time ceiling, independent of protocol readiness. */
export const STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS = 10 * 60_000

export type StructuredAgentSessionStartupLimits = { ceilingMs: number }

export const STRUCTURED_AGENT_SESSION_STARTUP_LIMITS: StructuredAgentSessionStartupLimits = {
  ceilingMs: STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS
}

export type StructuredAgentSessionStartupAttempt = {
  /** Unique even when a lease fence is reused. */
  readonly attemptId: string
  readonly identity: AgentSessionJournalIdentity
  readonly fence: number
  readonly spawnToken: string
  /** Pinned launch identity/location; adapters must not re-resolve. */
  readonly launch: Pick<AgentSessionRecord, 'location' | 'accountHome' | 'launchDirectory'>
  /** Saved launch intent, never catalog guesses. */
  readonly options?: Readonly<Record<string, string>>
  /** Bot-owned launch seed adopted at acquisition, excluding global/inferred and provider defaults. */
  readonly botLaunchSnapshot?: BotSessionLaunchSnapshot
  readonly permissionMode?: AgentChatPermissionChoice
  /** Provider events may begin before spawn returns. */
  readonly events?: StructuredAgentSessionEventSink
  /** Attempt-scoped background evidence; adapters use registration reporting when absent. */
  readonly childWork?: (evidence: AgentChildWorkEvidence[]) => void
  /** Stop/close/quit/expiry requires adapter cleanup and failed spawn. */
  readonly signal?: AbortSignal
  /** A replayed start's: the account home its replay was allowed for. An adapter that resolves
   *  its launch home refuses, before spawning, a launch on any other with
   *  `launchAccountFencedError`. */
  readonly accountFence?: AgentSessionAccountHome
}

export class StructuredAgentSessionStartupExpiredError extends Error {
  constructor() {
    super('the agent stopped making progress before it finished starting')
    this.name = 'StructuredAgentSessionStartupExpiredError'
  }
}

export function isStructuredAgentSessionStartupExpired(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'StructuredAgentSessionStartupExpiredError'
}

/** How long after an acquisition's own root exit its adapter may take to answer for the start.
 *  Every adapter's post-exit work (output drain, initialize-answer join) finishes well inside it. */
export const STRUCTURED_AGENT_SESSION_STARTUP_EXIT_GRACE_MS = 5_000

/** The adapter gave no outcome within the grace after its process exited: a broken contract. */
export class StructuredAgentSessionStartupContractError extends Error {
  constructor(agent: string) {
    super(`the ${agent} adapter gave no startup outcome after its process exited`)
    this.name = 'StructuredAgentSessionStartupContractError'
  }
}

export function isStructuredAgentSessionStartupContractBreach(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'StructuredAgentSessionStartupContractError'
}

export type StructuredAgentSessionAcquisitionReceipt = Pick<
  StructuredAgentSessionStartupAttempt,
  'attemptId' | 'fence' | 'spawnToken'
> & {
  location: AgentSessionExecutionLocation
  process?: AgentSessionProcessIdentity
}
