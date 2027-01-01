// Replace an outgrown child only when its provider needs acquisition to apply the current choice.

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { USER_MESSAGE_SOURCE } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { isAgentChildWorkKind } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWorkAnswer } from '../../agent-session-journal/current-work/journal-work-read'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import {
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads
} from '../termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  hostUsageLimitContinueTag,
  usageLimitContinueTag
} from './structured-agent-session-usage-limit-chain'
import { childHasResetLaunchOptions } from '../options/structured-agent-session-launch-reset'

type OutgrownChildReading = Pick<
  StructuredAgentSessionHostSession,
  'child' | 'operationalRevision'
> & {
  journal: Pick<AgentSessionJournal, 'reads' | 'cursor' | 'physicalCursor'>
}

/** The saved refusals join the agent's own marks, which outlast the turn that was refused. */
export function noteRefusedModels(
  child: NonNullable<OutgrownChildReading['child']>,
  refused: readonly string[] | undefined
): void {
  const all = refused && [...(child.refusedModels ?? []), ...refused]
  child.refusedModels = all ? [...new Set(all)] : child.refusedModels
}

/** Wait for the lead’s wake-up after child completion; unlike idle sweep, immediate restart has no window. */
export function structuredAgentSessionChildOwesWakeUp(
  ended: number | undefined,
  childWork: readonly AgentChildWorkView[] | undefined
): boolean {
  return (childWork ?? []).some(
    (work) =>
      work.settledAt !== undefined &&
      (ended === undefined || work.settledAt > ended) &&
      // The lead gets no notice of a stopped command, only of a stopped agent.
      (work.outcome !== 'cancelled' || isAgentChildWorkKind(work.kind))
  )
}

function isPersonSend(submission: AgentJournalSubmission | undefined): boolean {
  if (!submission) {
    return false
  }
  return (
    submission.source?.kind === USER_MESSAGE_SOURCE.kind ||
    (submission.source === undefined && submission.origin === 'client')
  )
}

/** Compare the actual launch mode so replacement cannot loop. */
async function launchedWithOtherPermissionMode(
  child: OutgrownChildReading['child'],
  current: (() => Promise<AgentChatPermissionChoice | null>) | undefined,
  requiresAcquisition: ((mode: AgentChatPermissionChoice) => boolean) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !child.permissionMode || !current) {
    return false
  }
  const mode = await current()
  return (
    mode !== null &&
    (requiresAcquisition ? requiresAcquisition(mode) : mode !== child.permissionMode)
  )
}

function picksNewLaunchModel(
  body: AgentJournalMessageItem | null,
  next: AgentJournalSubmission | undefined,
  requiresModelTransitionRestart: ((next: AgentJournalSubmission) => boolean) | undefined
): boolean {
  if (!next || !requiresModelTransitionRestart) {
    return false
  }
  return body !== null && requiresModelTransitionRestart(next)
}

/** Loop-free while a start launches under the account `current` reads; a read that throws is no
 *  answer, so unreadable account evidence replaces nothing. In one home, the account key a start
 *  would record now tells accounts apart (agy swaps its one login there). */
export async function launchedUnderOtherAccount(
  child: OutgrownChildReading['child'],
  current: (() => Promise<AgentSessionAccountHome | null>) | undefined,
  currentKey: (() => string | null) | undefined,
  authRetired?: () => boolean | Promise<boolean>,
  keepChild?: boolean
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close) {
    return false
  }
  if ((await authRetired?.()) === true) {
    return true
  }
  if (keepChild) {
    return false
  }
  if (child.accountHome && current) {
    const home = await current().catch(() => null)
    if (home !== null && !agentSessionAccountHomesEqual(home, child.accountHome)) {
      return true
    }
  }
  const key = child.accountKey === undefined ? null : (currentKey?.() ?? null)
  return key !== null && key !== child.accountKey
}

/** The bot's tools changed since this child launched; a start reads them again. */
async function launchedWithOtherTools(
  child: OutgrownChildReading['child'],
  changed: (() => Promise<boolean>) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !changed) {
    return false
  }
  return await changed().catch(() => false)
}

/** The installed CLI changed since this child launched; a start resumes on the new binary. */
async function launchedWithOutdatedCli(
  child: OutgrownChildReading['child'],
  outdated: (() => Promise<boolean>) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !outdated) {
    return false
  }
  return await outdated().catch(() => false)
}

/** Startup-only bot folder config changed since this child launched; a fresh child reads it again. */
async function launchedWithOtherStartupConfig(
  child: OutgrownChildReading['child'],
  changed: (() => Promise<boolean>) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !changed) {
    return false
  }
  return await changed().catch(() => false)
}

async function launchedWithReloadRequested(
  child: OutgrownChildReading['child'],
  requested: (() => Promise<boolean> | boolean) | undefined
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close || !requested) {
    return false
  }
  return (await Promise.resolve(requested()).catch(() => false)) === true
}

function canReuseLimitAgent(
  deps: Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2],
  child: NonNullable<OutgrownChildReading['child']>,
  limitContinue: boolean,
  switched: boolean
): boolean {
  return (
    limitContinue &&
    !switched &&
    deps.provider === 'antigravity' &&
    !!child.accountKey &&
    child.accountKey === deps.launchAccountKey?.() &&
    !childHasResetLaunchOptions(child) &&
    !deps.launchAuthRetired?.()
  )
}

export type OutgrownAccountSwitchOutcome = 'current' | 'retired' | 'deferred'

/** Retire under serialization only when no work is owed; failed Stop leaves a close for startup to join. */
export async function retireOutgrownStructuredAgentSessionChild(
  sessionId: string,
  session: OutgrownChildReading | undefined,
  deps: {
    /** Read records only for child endings the lead has not answered. */
    work: StructuredAgentSessionChildWorkReads & {
      childWork: () => readonly AgentChildWorkView[] | undefined
      holdsAccountSwitch?: () => boolean
    }
    launchPermission?: () => Promise<AgentChatPermissionChoice | null>
    launchAccountHome?: () => Promise<AgentSessionAccountHome | null>
    launchAccountKey?: () => string | null
    provider?: string
    keepChild?: boolean
    accountReplaced?: (override?: 'spent') => void
    launchAuthRetired?: () => boolean
    launchAuthSwitched?: () => boolean | Promise<boolean>
    launchToolsChanged?: () => Promise<boolean>
    refusedCliRefresh?: () => Promise<'due' | 'not-due' | 'pending'>
    launchCliOutdated?: () => Promise<boolean>
    launchStartupConfigChanged?: () => Promise<boolean>
    reloadRequested?: () => Promise<boolean> | boolean
    runLaunchFence?: number
    /** The send about to be handed over; a new model pick may need the requested approval mode. */
    next?: AgentJournalSubmission
    requiresModelTransitionRestart?: (next: AgentJournalSubmission) => boolean
    permissionRequiresAcquisition?: (mode: AgentChatPermissionChoice) => boolean
    /** `onlyIf` is decided at the instant the child would be marked closing. */
    stopAgent: (sessionId: string, onlyIf?: () => boolean, onEvicted?: () => void) => Promise<void>
    logger: StructuredAgentSessionLogger
    /** An account switch, with no send to hand over: only the account the child launched under
     *  outgrows it. `committed` is false once the selection it was told of is pending or replaced;
     *  `currentWorkOnce` is null when the journal moved while it read. */
    accountSwitch?: {
      committed: () => boolean
      currentWorkOnce: () => Promise<JournalWorkAnswer<'child-work'> | null>
    }
  }
): Promise<OutgrownAccountSwitchOutcome> {
  if (!session?.child) {
    return 'current'
  }
  const { child } = session
  const { accountSwitch } = deps
  if (accountSwitch) {
    if (child.phase === 'starting') {
      return accountSwitch.committed() ? 'deferred' : 'current'
    }
    if (child.close) {
      if (child.close.cause === 'evict' && accountSwitch.committed()) {
        // Omit `onlyIf`: stopStructuredAgentSessionAgentUnderSerialize skips when `onlyIf && child.close`.
        await stopOutgrown(sessionId, deps)
      }
      return session.child === child && accountSwitch.committed() ? 'deferred' : 'retired'
    }
    // The account first: its lookup can wait on files while the provider opens work.
    if (
      !(await launchedUnderOtherAccount(
        child,
        deps.launchAccountHome,
        deps.launchAccountKey,
        deps.launchAuthRetired,
        deps.keepChild
      ))
    ) {
      return 'current'
    }
    const unchanged = unchangedStructuredAgentSessionChild(session, child)
    const work = await accountSwitch.currentWorkOnce()
    // Uncertain or owed (a lead's wake-up for a finished background task included): keep it.
    // Child work and held sends change without a journal row, so the stop asks again at the end.
    const owes = (answer: JournalWorkAnswer<'child-work'>) =>
      deps.work.holdsAccountSwitch?.() ||
      structuredAgentSessionChildHasOpenWork(deps.work, answer) ||
      structuredAgentSessionChildOwesWakeUp(answer.newestTurnCompletedAt, deps.work.childWork())
    if (!work || owes(work)) {
      return 'deferred'
    }
    // Anything written since that read, owed since, or the selection moving on keeps the agent.
    await stopOutgrown(
      sessionId,
      deps,
      () => unchanged() && !owes(work) && accountSwitch.committed(),
      deps.accountReplaced
    )
    return session.child === child && accountSwitch.committed() ? 'deferred' : 'retired'
  }
  const facts = await session.journal.reads.outgrownChild({
    fence: child.fence,
    launchFence: deps.runLaunchFence,
    readSavedRefusals: !child.refusedModels,
    ...(deps.next ? { nextClientMessageId: deps.next.clientMessageId } : {})
  })
  const running = child.phase !== 'starting' && !child.close
  noteRefusedModels(child, facts.refusedModels)
  const refusedCli = running ? await deps.refusedCliRefresh?.() : 'not-due'
  if (refusedCli === 'pending') {
    return 'deferred'
  }
  const reason =
    refusedCli === 'due'
      ? 'cli-upgrade'
      : running && facts.signedOut
        ? 'signed-out'
        : running && facts.limitedTurn
          ? 'usage-limit'
          : picksNewLaunchModel(facts.nextMessage, deps.next, deps.requiresModelTransitionRestart)
            ? 'model'
            : childHasResetLaunchOptions(child)
              ? 'options-reset'
              : (await launchedWithOtherPermissionMode(
                    session.child,
                    deps.launchPermission,
                    deps.permissionRequiresAcquisition
                  ))
                ? 'permission-mode'
                : (await launchedUnderOtherAccount(
                      session.child,
                      deps.launchAccountHome,
                      deps.launchAccountKey,
                      deps.launchAuthRetired,
                      deps.keepChild
                    ))
                  ? 'account'
                  : (await launchedWithOtherTools(session.child, deps.launchToolsChanged))
                    ? 'tools'
                    : (await launchedWithOutdatedCli(session.child, deps.launchCliOutdated))
                      ? 'cli-upgrade'
                      : (await launchedWithOtherStartupConfig(
                            session.child,
                            deps.launchStartupConfigChanged
                          ))
                        ? 'startup-config'
                        : (await launchedWithReloadRequested(session.child, deps.reloadRequested))
                          ? 'reload'
                          : null
  if (reason === null) {
    return 'current'
  }
  const spentAccount = reason === 'usage-limit' || reason === 'signed-out'
  // Once switched away from a spent account (excluding same-account auth retirement), open
  // subagents no longer hold replacement, and a person's send also retires over background commands.
  const switchedSpentAccount =
    spentAccount &&
    (await launchedUnderOtherAccount(
      session.child,
      deps.launchAccountHome,
      deps.launchAccountKey,
      deps.launchAuthSwitched
    ))
  const next = deps.next
  const continuation = next?.usageLimitContinuation ?? facts.limitedTurn
  const limitContinue =
    reason === 'usage-limit' &&
    continuation !== undefined &&
    hostUsageLimitContinueTag(next) === usageLimitContinueTag(continuation)
  if (
    canReuseLimitAgent(deps, child, limitContinue, switchedSpentAccount) &&
    !(await launchedWithOtherTools(child, deps.launchToolsChanged)) &&
    !(await launchedWithOtherStartupConfig(child, deps.launchStartupConfigChanged)) &&
    !(await launchedWithReloadRequested(child, deps.reloadRequested))
  ) {
    return 'current'
  }
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const work = await deps.work.currentWork()
  const childWorkBlocks = () =>
    !switchedSpentAccount
      ? deps.work.childWorkOpen()
      : !isPersonSend(next) &&
        (deps.work.nonAgentChildWorkOpen ?? deps.work.childWorkOpen)(limitContinue)
  const owes = () =>
    structuredAgentSessionChildHasOpenWork(
      { ...deps.work, childWorkOpen: childWorkBlocks },
      work
    ) ||
    (!spentAccount &&
      structuredAgentSessionChildOwesWakeUp(facts.newestTurnCompletedAt, deps.work.childWork()))
  if (owes()) {
    return 'deferred'
  }
  // Says why, so an agent replaced instead of changed live can be traced.
  deps.logger.warn('replacing an outgrown agent', { scope: 'outgrown-child', sessionId, reason })
  // A wake-up or provider write after the work read is new work the stop must not cut.
  await stopOutgrown(
    sessionId,
    deps,
    () => unchanged() && !owes(),
    reason === 'account' || switchedSpentAccount
      ? () => deps.accountReplaced?.(reason === 'usage-limit' ? 'spent' : undefined)
      : undefined
  )
  return session.child === child ? 'deferred' : 'retired'
}

function stopOutgrown(
  sessionId: string,
  deps: Pick<
    Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2],
    'stopAgent' | 'logger'
  >,
  onlyIf?: () => boolean,
  onEvicted?: () => void
): Promise<void> {
  return deps.stopAgent(sessionId, onlyIf, onEvicted).catch((error: unknown) =>
    deps.logger.warn('replacing an outgrown agent failed', {
      scope: 'outgrown-child',
      sessionId,
      error
    })
  )
}

export async function structuredAgentSessionChildOwesWork(
  work: StructuredAgentSessionChildWorkReads & {
    childWork: () => readonly AgentChildWorkView[] | undefined
  }
): Promise<boolean> {
  const current = await work.currentWork()
  return (
    structuredAgentSessionChildHasOpenWork(work, current) ||
    structuredAgentSessionChildOwesWakeUp(current?.newestTurnCompletedAt, work.childWork())
  )
}
