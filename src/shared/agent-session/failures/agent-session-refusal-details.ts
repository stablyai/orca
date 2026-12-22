// Codes span situations with different next steps (cleared chat versus busy command). Name only a listed reason; otherwise omit it for the code fallback, as older hosts do.

import type { AgentSessionAccountKind } from './agent-session-availability'
import type { AgentJournalResolution } from '../journal/agent-session-journal-types'
import {
  readAgentCliInstallationProblem,
  type AgentCliInstallationProblem
} from '../../agent-launch/catalog/agent-cli-installation-problem'
import {
  readCodexInstallationProblem,
  type CodexInstallationProblem
} from '../../agent-launch/startup/codex-cli-installation'
import {
  readAgentSessionArgumentProblem,
  type AgentSessionArgumentProblem
} from './agent-session-argument-problem'
import type { AgentSessionRewindReason } from '../lifecycle/rewind/agent-session-rewind-reasons'
import { readAgentSessionLegacyRefusalFacts } from './agent-session-legacy-refusal-fields'
import {
  readAgentSessionExpiredAttachments,
  type AgentSessionExpiredAttachment
} from './agent-session-expired-attachments'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { readBotFailure, type BotFailure } from '../../bots/bot-failure-copy'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import type {
  AgentSessionOwnerVerdict,
  AgentSessionWireRefusalCode
} from './agent-session-wire-refusals'

export const AGENT_SESSION_REFUSAL_REASONS = {
  agent_session_operation_invalid: [
    // The request
    'requestMalformed',
    'operationIdInvalid',
    'messageIdReused',
    'operationRefusedEarlier',
    'journalWriteFailed',
    /** A Stop that could not be saved. */
    'stopFailed',
    /** A card's Cancel whose dismissal could not be saved. */
    'cancelNotSaved',
    /** The message names a chat attachment the host no longer stores. */
    'attachmentExpired',
    // The conversation's state
    'conversationCleared',
    /** Older hosts only: a /clear that never committed; its replacement may not exist. */
    'clearUnconfirmed',
    /** Older hosts only: a command blocked behind that /clear. */
    'conversationCommandUnconfirmed',
    'conversationCommandInFlight',
    'handoffInFlight',
    'turnActive',
    'continuationSuperseded',
    /** A queued card's Send handed the person's earlier steers over, then the card was refused. */
    'earlierQueuedMessagesSent',
    'promptPending',
    'backgroundTasksRunning',
    'workerTaskOpen',
    'messagesUnsettled',
    /** The chat's queued messages hold too much text to show on every client. */
    'queueTooLarge',
    'rewindRefused',
    'rewindUnconfirmed',
    // A prompt card or an option
    'promptGone',
    /** The agent that raised the prompt has ended, so nothing can take its answer. */
    'promptOwnerEnded',
    'optionRejected',
    /** A pick to an agent with no approval modes, from a chat that asks before the agent acts. */
    'pickDropsApprovals',
    /** A pick to an agent this host cannot run. */
    'pickUnavailable',
    // The provider
    'providerStarting',
    'goalsUnsupported',
    /** The agent's own config turns goals off, as Codex's `[features] goals = false`. */
    'goalsDisabled',
    'providerRejected',
    'providerStartFailed',
    'savedConversationMissing',
    'claudeBackgroundSessionOwned',
    'notSignedIn',
    /** agy hit a network error reaching Google while refreshing its saved OAuth login. */
    'antigravityAuthUnreachable',
    /** The agent's CLI is not installed on the host that would run it. */
    'cliMissing',
    'historyTooLarge',
    /** The launch's own Anthropic sign-in variables would override the managed Claude account. */
    'managedAccountEnvOverride',
    'accountSwitchInProgress',
    /** A Claude account is added in WSL and no Windows one is selected, which a chat can't run under. */
    'managedAccountUnsupported',
    /** A floating chat resumes only in the folder it ran in, and that folder is gone. */
    'launchFolderMissing',
    /** The chat's transcript is in a Claude account other than the selected one. */
    'historyInOtherAccount',
    /** The selected Claude account's folder is gone. */
    'claudeAccountFolderMissing',
    /** The selected Claude account's folder could not be set up. */
    'claudeAccountSetupFailed',
    /** Codex's System Default ~/.codex was missing when a shared server would start in it. */
    'codexSystemHomeMissing',
    /** Settings → Agents → Command names no program this host can run. */
    'agentCommandNotRunnable',
    /** The runtime Orca installs for the agent is not installed on this host. */
    'runtimeNotInstalled',
    /** AGY's permission list for this host or account omits the requested Auto mode. */
    'autoPermissionUnavailable',
    /** The agent refuses Full access while it runs as root. */
    'fullAccessAsRoot',
    /** A bot's tools would run without its limits: Orca's plugin for the agent is off. */
    'botToolsNeedStatusHooks',
    /** A bot's tools would run without its limits: the agent's shared process kept an older plugin. */
    'botToolsGatewayOutdated',
    /** Orca's launch preparation on the host failed before any agent process was spawned. */
    'launchPreparationFailed',
    /** A terminal may still be writing the chat's conversation, so its agent did not start. */
    'conversationOpenInTerminal',
    'conversationOpenElsewhere',
    /** The agent started, then Orca could not open the chat's conversation for it. */
    'attachFailed'
  ],
  agent_session_ownership_unknown: [
    'sessionNotAttached',
    'noLiveOwner',
    /** Orca cannot prove an agent process it recorded or started has exited. */
    'ownerUnproven',
    'claimConflicted',
    'recordMissing',
    'replaySuperseded',
    'leaseMoved',
    'spawnIdentityMismatch',
    'notResumable',
    'noProviderChild',
    'conversationHeldElsewhere',
    /** A stop's close cannot prove child exit; it takes no input and no replacement starts beside it. Sent with ownerVerdict: unverifiable. */
    'previousExitUnverifiable'
  ],
  agent_session_conflict: [
    'chatStarting',
    'ownerUnproven',
    'claimConflicted',
    'ownerAlive',
    'identityMismatch',
    'sessionExists',
    'conversationHeldElsewhere',
    'tabIdTaken'
  ],
  execution_owner_reconciling: [
    'hostReconciling',
    'recordUnreadable',
    /** A queued mail card whose mailbox Orca cannot yet confirm still owes it to this chat. */
    'mailOwnerUnconfirmed'
  ],
  agent_session_checkpoint_stale: ['fenceStale', 'leaseMoved', 'recordMissing'],
  agent_session_identity_required: ['recordMissing', 'transcriptNotFound', 'transcriptUnreadable'],
  agent_session_operation_conflict: ['fingerprintMismatch', 'operationIdReused', 'handoffInFlight'],
  agent_session_operation_expired: ['operationExpired'],
  agent_session_operation_capacity: ['operationCapacity'],
  agent_session_operation_unknown: [
    'outcomeUnknown',
    'resultLost',
    'rewindUnconfirmed',
    'tabUnconfirmed'
  ],
  agent_session_item_revision_stale: ['promptMoved'],
  agent_session_already_resolved: ['promptAlreadyResolved'],
  agent_session_journal_unreadable: [
    /** SQLite reports the chat's journal damaged or not a database; no retry reads past it. */
    'journalCorrupt',
    /** Any other failed open, which can clear. */
    'journalUnavailable',
    /** The disk refused the chat's write; it opens once space is freed. */
    'journalStorageFull',
    /** A newer Orca wrote the journal, or this chat's rows; only an update writes past it. */
    'journalWrittenByNewerOrca'
  ],
  structured_agent_session_unsupported: [
    'clientCapabilityMissing',
    'hostDisabled',
    'hostUnsupported'
  ],
  // Sent with no reason when starting the agent for an operation throws; older clients read it too.
  agent_session_owner_restart_failed: []
} as const satisfies Record<AgentSessionWireRefusalCode, readonly string[]>

export type AgentSessionRefusalReason<C extends AgentSessionWireRefusalCode> =
  (typeof AGENT_SESSION_REFUSAL_REASONS)[C][number]

/** A reason under any code, for a reader that keys words on the name alone. */
export type AgentSessionAnyRefusalReason = AgentSessionRefusalReason<AgentSessionWireRefusalCode>

type RewindFacts = {
  /** Which rewind check refused. */
  rewindReason?: AgentSessionRewindReason
}

type PromptFacts = {
  /** The revision the host actually holds. */
  currentRevision?: number
  /** The winning answer and who gave it. */
  resolution?: AgentJournalResolution
}

type NoFacts = Record<never, never>

export type AgentSessionConversationOwner = { sessionId: string; workspaceId: string }

type ConversationOwnerFacts = { owner?: AgentSessionConversationOwner }

/** Why a queued card's Send refused the card itself, named by the reason it is refused with alone;
 *  `verificationUnavailable`: its bot group guard could not be asked just now; `queuedCardChanged`:
 *  the card changed underneath the Send. */
const QUEUED_CARD_REFUSALS = [
  'continuationSuperseded',
  'mailOwnerUnconfirmed',
  'verificationUnavailable',
  'queuedCardChanged'
] as const

export type AgentSessionQueuedCardRefusal = (typeof QUEUED_CARD_REFUSALS)[number]

function isAgentSessionQueuedCardRefusal(value: unknown): value is AgentSessionQueuedCardRefusal {
  return QUEUED_CARD_REFUSALS.some((refusal) => refusal === value)
}

/** The facts a code carries beside its reason. */
type AgentSessionRefusalFactsByCode = {
  agent_session_operation_invalid: RewindFacts & {
    account?: AgentSessionAccountKind
    argumentProblem?: AgentSessionArgumentProblem
    /** The chat's agent a `stopFailed` Stop could not stop, stayed on when `pickUnavailable` refused a switch, or refused `autoPermissionUnavailable`. */
    agent?: TuiAgent
    /** The picked agent `pickUnavailable` could not switch to. */
    targetAgent?: TuiAgent
    agentInstallation?: AgentCliInstallationProblem
    /** Codex's binary problem as builds before `agentInstallation` send and read it. */
    codexInstallation?: CodexInstallationProblem
    /** On `attachmentExpired`: which uploads, so a client can name them and mark their chips. */
    expiredAttachments?: readonly AgentSessionExpiredAttachment[]
    /** On `earlierQueuedMessagesSent`: why the pressed card itself was refused. */
    queuedCardRefusal?: AgentSessionQueuedCardRefusal
    /** On `earlierQueuedMessagesSent`: the bot group guard's own refusal of the pressed card. */
    botFailure?: BotFailure
  }
  agent_session_operation_unknown: RewindFacts
  agent_session_checkpoint_stale: {
    /** So the client can retry without another round trip. */
    currentFence?: number
  }
  agent_session_item_revision_stale: PromptFacts
  agent_session_already_resolved: PromptFacts
  agent_session_ownership_unknown: ConversationOwnerFacts
  agent_session_conflict: ConversationOwnerFacts
  execution_owner_reconciling: NoFacts
  agent_session_identity_required: {
    /** On `transcriptUnreadable`: the conversation ran in another folder, so no retry opens it here.
     *  A fact, not a reason, so released clients still read the refusal as before. */
    otherFolder?: true
  }
  agent_session_operation_conflict: NoFacts
  agent_session_operation_expired: NoFacts
  agent_session_operation_capacity: NoFacts
  agent_session_journal_unreadable: NoFacts
  structured_agent_session_unsupported: {
    /** On `hostUnsupported`: the installed release is older than chats need. Older clients drop it. */
    agentInstallation?: AgentCliInstallationProblem
  }
  agent_session_owner_restart_failed: NoFacts
}

/** exited proves no process still runs for a failed create, regardless of refusal code, so a fresh operation cannot collide. */
type AgentSessionRefusalCommonFacts = { ownerVerdict?: AgentSessionOwnerVerdict }

export type AgentSessionRefusalFacts<C extends AgentSessionWireRefusalCode> =
  AgentSessionRefusalFactsByCode[C] & AgentSessionRefusalCommonFacts

/** What an emitter must name: a reason its code lists, and that code's facts. */
export type AgentSessionRefusalDetailsByCode = {
  [C in AgentSessionWireRefusalCode]: {
    reason: AgentSessionRefusalReason<C>
  } & AgentSessionRefusalFacts<C>
}

/** Persist/wire listed details; omit reason when unclassified. Older hosts omit the whole object. */
export type AgentSessionRefusalDetails<C extends AgentSessionWireRefusalCode> = {
  reason?: AgentSessionRefusalReason<C>
} & AgentSessionRefusalFacts<C>

/** Details under whichever code, for a store that keeps them beside a code it reads as a string. */
export type AgentSessionAnyRefusalDetails = AgentSessionRefusalDetails<AgentSessionWireRefusalCode>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An agent this build can name; a newer host's agent reads as none. */
function isNamedAgent(value: unknown): value is TuiAgent {
  return typeof value === 'string' && Object.hasOwn(TUI_AGENT_DISPLAY_NAMES, value)
}

export function isAgentSessionRefusalReason<C extends AgentSessionWireRefusalCode>(
  code: C,
  value: unknown
): value is AgentSessionRefusalReason<C> {
  const reasons: readonly string[] = AGENT_SESSION_REFUSAL_REASONS[code]
  return typeof value === 'string' && reasons.includes(value)
}

/** Read only reasons/facts listed for the code from wire/ledger/stored failures; newer reasons become absent, and an empty result becomes undefined. */
export function readAgentSessionRefusalDetails<C extends AgentSessionWireRefusalCode>(
  code: C,
  value: unknown
): AgentSessionRefusalDetails<C> | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const facts = readAgentSessionLegacyRefusalFacts(code, value)
  const argumentProblem =
    code === 'agent_session_operation_invalid'
      ? readAgentSessionArgumentProblem(value.argumentProblem)
      : undefined
  const agentInstallation =
    code === 'agent_session_operation_invalid' || code === 'structured_agent_session_unsupported'
      ? readAgentCliInstallationProblem(value.agentInstallation)
      : undefined
  const codexInstallation =
    code === 'agent_session_operation_invalid'
      ? readCodexInstallationProblem(value.codexInstallation)
      : undefined
  const expiredAttachments =
    code === 'agent_session_operation_invalid' && value.reason === 'attachmentExpired'
      ? readAgentSessionExpiredAttachments(value.expiredAttachments)
      : undefined
  const earlierQueuedSent =
    code === 'agent_session_operation_invalid' && value.reason === 'earlierQueuedMessagesSent'
  const botFailure = earlierQueuedSent ? readBotFailure(value.botFailure) : null
  const owner =
    (code === 'agent_session_conflict' || code === 'agent_session_ownership_unknown') &&
    value.reason === 'conversationHeldElsewhere' &&
    isRecord(value.owner) &&
    typeof value.owner.sessionId === 'string' &&
    value.owner.sessionId.trim().length > 0 &&
    typeof value.owner.workspaceId === 'string' &&
    value.owner.workspaceId.trim().length > 0
      ? { sessionId: value.owner.sessionId, workspaceId: value.owner.workspaceId }
      : undefined
  const read = {
    ...(isAgentSessionRefusalReason(code, value.reason) ? { reason: value.reason } : {}),
    ...facts,
    ...(owner ? { owner } : {}),
    ...(code === 'agent_session_operation_invalid' &&
    value.reason === 'notSignedIn' &&
    (value.account === 'managed' || value.account === 'system')
      ? { account: value.account }
      : {}),
    ...(argumentProblem ? { argumentProblem } : {}),
    ...(code === 'agent_session_operation_invalid' &&
    (value.reason === 'stopFailed' ||
      value.reason === 'pickUnavailable' ||
      value.reason === 'autoPermissionUnavailable') &&
    isNamedAgent(value.agent)
      ? { agent: value.agent }
      : {}),
    ...(code === 'agent_session_operation_invalid' &&
    value.reason === 'pickUnavailable' &&
    isNamedAgent(value.targetAgent)
      ? { targetAgent: value.targetAgent }
      : {}),
    ...(agentInstallation ? { agentInstallation } : {}),
    ...(codexInstallation ? { codexInstallation } : {}),
    ...(expiredAttachments ? { expiredAttachments } : {}),
    ...(earlierQueuedSent && isAgentSessionQueuedCardRefusal(value.queuedCardRefusal)
      ? { queuedCardRefusal: value.queuedCardRefusal }
      : {}),
    ...(botFailure ? { botFailure } : {}),
    ...(code === 'agent_session_identity_required' &&
    value.reason === 'transcriptUnreadable' &&
    value.otherFolder === true
      ? { otherFolder: true }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reason was checked against `code`'s list and only the facts `code` lists (plus the verdict every code may carry) were kept.
  return Object.keys(read).length > 0 ? (read as AgentSessionRefusalDetails<C>) : undefined
}
