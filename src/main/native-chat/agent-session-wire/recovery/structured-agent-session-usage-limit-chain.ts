import { canonicalCooldownPayerId } from '#shared/agent-accounts/account-cooldown-codec'
import { createHash } from 'node:crypto'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentJournalSubmissionProvenUnwritten,
  agentJournalSubmissionReturnedToCard
} from '#shared/agent-session/requests/agent-session-queued-submission'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionLaunchedAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { NativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** Automatic continues a chain may spend before Orca leaves the chat to the person. */
export const USAGE_LIMIT_CONTINUE_CHAIN_LIMIT = 5

export const isEligibleSwitchChain = (chain: number): boolean =>
  chain >= 0 && chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT

export const usageLimitContinueIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => JSON.stringify([cut.turnItemId, cut.resetsAt])

/** Set on a cut whose reset is the time its chat moved accounts (see `withSwitchReset`). */
export type SwitchReset = { resetFromSwitch?: true }

/** The identity of the cut as its journal reads, before a switch stood in for its reset. */
export const switchFreeIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'> & SwitchReset
): string => usageLimitContinueIdentity(cut.resetFromSwitch ? { turnItemId: cut.turnItemId } : cut)

/** Names the cut an automatic continue answers; its message id carries this, so the journal keeps the chain. */
export const usageLimitContinueTag = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
) => createHash('sha256').update(usageLimitContinueIdentity(cut)).digest('hex').slice(0, 16)

export const hostUsageLimitContinueTag = (
  input?: Pick<AgentJournalSubmission, 'origin' | 'clientMessageId'>
) =>
  input?.origin === 'host'
    ? /^\d{13}-([0-9a-f]{16})[0-9a-f]{16}$/.exec(input.clientMessageId)?.[1]
    : undefined

export function unsentContinueTag(send: AgentJournalSubmission) {
  if (
    send.origin !== 'host' ||
    send.source ||
    agentJournalSubmissionReturnedToCard(send) ||
    send.dispatchState !== 'rejected' ||
    send.answeredInTurn ||
    send.handoverRecorded !== true ||
    send.handedOverAt !== undefined
  ) {
    return undefined
  }
  const failure = readWholeAgentSessionFailureFact(send.rejection)
  const refusal = failure?.refusal
  if (
    !failure ||
    failure.argumentProblem ||
    (refusal &&
      (refusal.code !== 'agent_session_operation_invalid' ||
        refusal.details?.reason !== 'attachFailed' ||
        refusal.details.agentInstallation ||
        refusal.details.codexInstallation ||
        refusal.details.argumentProblem))
  ) {
    return undefined
  }
  if (
    failure.kind === 'hostRestarted' ||
    failure.kind === 'hostStopped' ||
    failure.kind === 'hostFault' ||
    failure.kind === 'restartFailed' ||
    failure.kind === 'startFailed' ||
    failure.kind === 'providerStartFailed' ||
    (failure.kind === 'notDelivered' && (refusal || failure.neverReachedAgent))
  ) {
    return hostUsageLimitContinueTag(send)
  }
  return undefined
}

export const atQuota = (cut: Pick<HostUsageLimitCut, 'signedOut' | 'switchOnly'>) =>
  cut.signedOut ? cut.signedOut.cause === 'quota' : !cut.switchOnly

/** `<13-digit time>-<tag><16 random hex>`, as the sweep writes it. */
export function usageLimitContinueMessageId(at: number, tag: string, random: string): string {
  return `${Math.trunc(at).toString().padStart(13, '0')}-${tag}${random}`
}

export type HostUsageLimitOnwardCause =
  | 'signed-out'
  | 'quota'
  | 'prediction-denied'
  | 'model-unavailable'

export type HostUsageLimitFailedContinue = {
  at: number
  fence?: number
  /** Defaults to `'signed-out'` when omitted. */
  cause?: HostUsageLimitOnwardCause
  model?: string
  /** Latest failure's quota reset time when `cause === 'quota'` reported one. */
  resetsAt?: number
  /** Latest failed continuation turn id when the onward failure ended a turn. */
  turnItemId?: string
  /** The account that turn ran on; a queued message can restart the agent before the next move. */
  launchAccount?: AgentSessionLaunchedAccount
  /** With `'signed-out'`: the login works, but its account has no plan. */
  noSubscription?: NoSubscriptionStop
}

/** Names the account whose usage limit started the walk, when its turn recorded one. */
export type NoSubscriptionStop = { limitedAccountId?: string }

export type UsageLimitBlock = { startedAt: number; earlyTries: number }

export const usageLimitAccountKey = (l?: AgentSessionLaunchedAccount) =>
  !l || l.route === 'unknown'
    ? undefined
    : l.route === 'system'
      ? null
      : l.accountId
        ? canonicalCooldownPayerId('antigravity', l.accountId)
        : undefined

/** A cut as the host's sweep reads it: with the chain that led to it and the runtime fence that
 *  ran its turn, which names the account it hit. */
export type HostUsageLimitCut = NativeChatUsageLimitCut & {
  chain: number
  block?: UsageLimitBlock
  retryUnsent?: true
  /** A timed retry uses the last quota for admission but still owes the original request. */
  replyTurnItemId?: string
  retryStoppedCommands?: true
  refused?: (AgentSessionUsageLimit & {
    id: string | null
    turnEndedAt: number
    codexModelLimit?: true
  })[]
  fence?: number
  /** Immutable host-only launch account pinned to this root turn at first execution. */
  launchAccount?: AgentSessionLaunchedAccount
  /** Model option the cut's turn ran with, when the journal recorded one. */
  model?: string
  turnStartedAt?: number
  /** True when the root turn failed with Antigravity prediction permission denial (no real quota limit). */
  switchOnly?: true
  /** Set when a host-tagged continue for this cut failed on a switched-to account. */
  signedOut?: HostUsageLimitFailedContinue
  /** True when the saved failure detail names a per-model Codex limit. */
  codexModelLimit?: true
}

export const usageLimitReplyTurns = (
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'signedOut' | 'replyTurnItemId'>
) => ({
  turnId: cut.replyTurnItemId ?? cut.turnItemId,
  failedTurnId: cut.replyTurnItemId ? cut.turnItemId : cut.signedOut?.turnItemId
})

export function matchesUsageLimitReply(cut: HostUsageLimitCut, turnItemId: string) {
  const { turnId, failedTurnId } = usageLimitReplyTurns(cut)
  return turnId === turnItemId || failedTurnId === turnItemId
}

export function hostContinueRejectionCause(
  input: AgentJournalSubmission
): HostUsageLimitOnwardCause | undefined {
  if (input.dispatchState !== 'rejected' || input.origin !== 'host') {
    return undefined
  }
  const fact = readWholeAgentSessionFailureFact(input.rejection)
  if (
    fact?.kind === 'providerRejected' &&
    fact.predictionPermissionDenied &&
    !fact.neverReachedAgent
  ) {
    return 'prediction-denied'
  }
  if (
    fact?.kind === 'modelUnavailable' &&
    fact.modelConfirmedGone === true &&
    !input.answeredInTurn &&
    agentJournalSubmissionProvenUnwritten(input)
  ) {
    return 'model-unavailable'
  }
  return fact?.kind === 'notSignedIn' ? 'signed-out' : undefined
}

/** What an account hold reads of a cut with a known reset. */
export type UsageLimitHoldCut = Pick<
  HostUsageLimitCut,
  | 'turnItemId'
  | 'turnEndedAt'
  | 'window'
  | 'blockers'
  | 'block'
  | 'refused'
  | 'launchAccount'
  | 'model'
  | 'codexModelLimit'
> & { resetsAt: number; chain?: number } & SwitchReset

/** Reads a chat's saved conversation without opening it, as main does for unopened chats. */
export async function readSavedUsageLimitCut(
  database: JournalSqlDatabase,
  id: string
): Promise<HostUsageLimitCut | null> {
  const epoch = await database.ensureSessionEpoch(id)
  return epoch === null ? null : journalSqlReads(database.readers, id).usageLimitCut()
}

/** Reads a chat's saved sweep cut, seeing through a signed-out host continue to the original cut. */
export async function readSavedUsageLimitSweepCut(
  database: JournalSqlDatabase,
  id: string
): Promise<HostUsageLimitCut | null> {
  const epoch = await database.ensureSessionEpoch(id)
  return epoch === null ? null : journalSqlReads(database.readers, id).usageLimitSweepCut()
}

/** Returns unopened sessions that are unmigrated or have a usage-limit status row at their current epoch,
 *  or null when the partial index is not yet built. */
export async function readUsageLimitCandidateSessions(
  database: Pick<JournalSqlDatabase, 'readOnly' | 'readers'>,
  sessionIds: readonly string[]
): Promise<string[] | null> {
  if (database.readOnly || sessionIds.length === 0) {
    return []
  }
  const result = await database.readers.database({
    kind: 'usage-limit-chats',
    sessionIds: [...sessionIds]
  })
  if (result.kind !== 'usage-limit-chats') {
    throw new Error('journal reader returned no usage-limit chats')
  }
  return result.sessionIds
}

/** Returns unopened sessions whose current epoch still has a running root turn, or null when unindexed. */
export async function readRunningRootCandidateSessions(
  database: Pick<JournalSqlDatabase, 'readOnly' | 'readers'>,
  sessionIds: readonly string[]
): Promise<string[] | null> {
  if (database.readOnly || sessionIds.length === 0) {
    return []
  }
  const result = await database.readers.database({
    kind: 'running-root-chats',
    sessionIds: [...sessionIds]
  })
  if (result.kind !== 'running-root-chats') {
    throw new Error('journal reader returned no running-root chats')
  }
  return result.sessionIds
}

export const CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS = 64

export type MigratedUsageLimitCutRead =
  | { kind: 'read'; cut: HostUsageLimitCut | null }
  | { kind: 'unmigrated' }
  | { kind: 'bounded' }

/** Read-only, signal-cancellable, row-bounded saved cut lookup that never promotes legacy journal conversion. */
export async function readMigratedSavedUsageLimitCut(
  database: Pick<JournalSqlDatabase, 'sessionEpoch' | 'readers'>,
  id: string,
  options?: { signal?: AbortSignal; maxRows?: number }
): Promise<MigratedUsageLimitCutRead> {
  const epoch = await database.sessionEpoch(id, options)
  if (epoch === null) {
    return { kind: 'unmigrated' }
  }
  const { bounded, cut } = await journalSqlReads(database.readers, id).usageLimitCutBounded(
    options?.maxRows ?? CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
    options
  )
  return bounded ? { kind: 'bounded' } : { kind: 'read', cut }
}

export const attemptIdentity = (cut: HostUsageLimitCut & SwitchReset) =>
  cut.signedOut
    ? JSON.stringify([switchFreeIdentity(cut), cut.signedOut.at, cut.signedOut.fence])
    : switchFreeIdentity(cut)

/** Completes a running root turn as a usage-limit failure if its usage-limit status row already committed. */
export async function repairRunningUsageLimitTurn(
  journal: AgentSessionJournal,
  fence: number,
  root?: Awaited<ReturnType<AgentSessionJournal['reads']['runningTurn']>>,
  onObservedRoot?: (
    running: Awaited<ReturnType<AgentSessionJournal['reads']['runningTurn']>>
  ) => void
): Promise<boolean> {
  const running = root === undefined ? await journal.reads.runningTurn({ root: true }) : root
  onObservedRoot?.(running)
  const turn = readAgentJournalTurn(running?.item.body)
  if (!running || turn?.state !== 'running') {
    return false
  }
  const status = await journal.reads.terminalUsageLimitStatus(running.item.itemId)
  if (!status) {
    return false
  }
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const began = Math.max(turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const completedAt =
    status.observedAt !== undefined ? Math.max(status.observedAt, began) : began || undefined
  await journal.appendLifecycleBatch({
    settlementId: `usage-limit-partial-commit:${running.item.itemId}`,
    fence,
    mutations: [
      {
        kind: 'item',
        itemId: running.item.itemId,
        body: agentJournalTurnBody({
          ...kept,
          state: 'completed',
          outcome: 'failure',
          ...(completedAt === undefined ? {} : { completedAt })
        }),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ]
  })
  return true
}
