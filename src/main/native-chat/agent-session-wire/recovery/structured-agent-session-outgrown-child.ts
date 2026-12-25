// Replace an outgrown child only when its provider needs acquisition to apply the current choice.

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { USER_MESSAGE_SOURCE } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { JournalWorkAnswer } from '../../agent-session-journal/journal-work-read'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import {
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads
} from '../termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { childHasResetLaunchOptions } from '../options/structured-agent-session-launch-reset'

type OutgrownChildReading = Pick<
  StructuredAgentSessionHostSession,
  'child' | 'operationalRevision'
> & {
  journal: Pick<AgentSessionJournal, 'reads' | 'cursor' | 'physicalCursor'>
}

/** Wait for the lead’s wake-up after child completion; unlike idle sweep, immediate restart has no window. */
export function structuredAgentSessionChildOwesWakeUp(
  ended: number | undefined,
  childWork: readonly AgentChildWorkView[] | undefined
): boolean {
  return (childWork ?? []).some(
    (work) => work.settledAt !== undefined && (ended === undefined || work.settledAt > ended)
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

/** Whether a child launched under the account a start would use now. A child still starting or
 *  closing, or an account that cannot be read, is `unknown`. In one home, the account key a start
 *  would record now tells accounts apart (agy swaps its one login there). */
async function childLaunchAccount(
  child: OutgrownChildReading['child'],
  current: (() => Promise<AgentSessionAccountHome | null>) | undefined,
  currentKey: (() => string | null) | undefined,
  authRetired?: () => boolean
): Promise<'same' | 'other' | 'unknown'> {
  if (!child || child.phase === 'starting' || child.close) {
    return 'unknown'
  }
  if (authRetired?.() === true) {
    return 'other'
  }
  const home = child.accountHome && current ? await current().catch(() => null) : undefined
  if (home && !agentSessionAccountHomesEqual(home, child.accountHome!)) {
    return 'other'
  }
  const key = child.accountKey === undefined ? null : (currentKey?.() ?? null)
  if (key !== null && key !== child.accountKey) {
    return 'other'
  }
  return home || (home === undefined && key !== null) ? 'same' : 'unknown'
}

/** Loop-free while a start launches under the account `current` reads; unreadable account evidence
 *  replaces nothing. */
export async function launchedUnderOtherAccount(
  ...reads: Parameters<typeof childLaunchAccount>
): Promise<boolean> {
  return (await childLaunchAccount(...reads)) === 'other'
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

/** Retire under serialization only when no work is owed; failed Stop leaves a close for startup to join. */
export async function retireOutgrownStructuredAgentSessionChild(
  sessionId: string,
  session: OutgrownChildReading | undefined,
  deps: {
    /** Read records only for child endings the lead has not answered. */
    work: StructuredAgentSessionChildWorkReads & {
      childWork: () => readonly AgentChildWorkView[] | undefined
    }
    launchPermission?: () => Promise<AgentChatPermissionChoice | null>
    launchAccountHome?: () => Promise<AgentSessionAccountHome | null>
    launchAccountKey?: () => string | null
    launchAuthRetired?: () => boolean
    launchToolsChanged?: () => Promise<boolean>
    launchCliOutdated?: () => Promise<boolean>
    /** The chat's own account pick made since the last send; a picked account replaces the agent
     *  even while it owes work, so no prompt after the pick runs on the old account. It stays
     *  pending until the agent is known to run on the picked account. */
    accountRepick?: { pending: () => boolean; settle: () => void }
    /** The send about to be handed over; a new model pick may need the requested approval mode. */
    next?: AgentJournalSubmission
    requiresModelTransitionRestart?: (next: AgentJournalSubmission) => boolean
    permissionRequiresAcquisition?: (mode: AgentChatPermissionChoice) => boolean
    /** `onlyIf` is decided at the instant the child would be marked closing. */
    stopAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
    logger: StructuredAgentSessionLogger
    /** An account switch, with no send to hand over: only the account the child launched under
     *  outgrows it. `committed` is false once the selection it was told of is pending or replaced;
     *  `currentWorkOnce` is null when the journal moved while it read. */
    accountSwitch?: {
      committed: () => boolean
      currentWorkOnce: () => Promise<JournalWorkAnswer<'child-work'> | null>
    }
  }
): Promise<void> {
  if (!session?.child) {
    return
  }
  const { child } = session
  const { accountSwitch } = deps
  if (accountSwitch) {
    // The account first: its lookup can wait on files while the provider opens work.
    if (
      !(await launchedUnderOtherAccount(
        child,
        deps.launchAccountHome,
        deps.launchAccountKey,
        deps.launchAuthRetired
      ))
    ) {
      return
    }
    const unchanged = unchangedStructuredAgentSessionChild(session, child)
    const work = await accountSwitch.currentWorkOnce()
    // Uncertain or owed (a lead's wake-up for a finished background task included): keep it.
    // Child work and held sends change without a journal row, so the stop asks again at the end.
    const owes = (answer: JournalWorkAnswer<'child-work'>) =>
      structuredAgentSessionChildHasOpenWork(deps.work, answer) ||
      structuredAgentSessionChildOwesWakeUp(answer.newestTurnCompletedAt, deps.work.childWork())
    if (!work || owes(work)) {
      return
    }
    // Anything written since that read, owed since, or the selection moving on keeps the agent.
    await stopOutgrown(
      sessionId,
      deps,
      () => unchanged() && !owes(work) && accountSwitch.committed()
    )
    return
  }
  const repicked = deps.accountRepick?.pending() === true
  const facts = await session.journal.reads.outgrownChild({
    fence: child.fence,
    ...(deps.next ? { nextClientMessageId: deps.next.clientMessageId } : {})
  })
  const reason =
    child.phase !== 'starting' && !child.close && facts.signedOut
      ? 'signed-out'
      : child.phase !== 'starting' && !child.close && facts.usageLimited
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
                    deps.launchAuthRetired
                  ))
                ? 'account'
                : (await launchedWithOtherTools(session.child, deps.launchToolsChanged))
                  ? 'tools'
                  : (await launchedWithOutdatedCli(session.child, deps.launchCliOutdated))
                    ? 'cli-upgrade'
                    : null
  // The pick applies whatever reason came first, so a spent old account cannot keep the agent.
  const repickApplies =
    repicked &&
    (reason === 'account' ||
      (reason !== null &&
        (await launchedUnderOtherAccount(
          session.child,
          deps.launchAccountHome,
          deps.launchAccountKey,
          deps.launchAuthRetired
        ))))
  // Only proof settles it: a reattached child still starting may turn out to run on the old account.
  if (
    repicked &&
    !repickApplies &&
    (await childLaunchAccount(
      session.child,
      deps.launchAccountHome,
      deps.launchAccountKey,
      deps.launchAuthRetired
    )) === 'same'
  ) {
    deps.accountRepick?.settle()
  }
  if (reason === null) {
    return
  }
  const spentAccount = reason === 'usage-limit' || reason === 'signed-out'
  // Once switched away from a spent account, open in-process subagents no longer hold replacement,
  // and a person's explicit send also retires over background commands instead of failing at once.
  const switchedSpentAccount =
    spentAccount &&
    (await launchedUnderOtherAccount(
      session.child,
      deps.launchAccountHome,
      deps.launchAccountKey,
      deps.launchAuthRetired
    ))
  const canDropNonAgentChildWork = switchedSpentAccount && isPersonSend(deps.next)
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const work = await deps.work.currentWork()
  const childWorkBlocks = () =>
    !switchedSpentAccount
      ? deps.work.childWorkOpen()
      : !canDropNonAgentChildWork && (deps.work.nonAgentChildWorkOpen ?? deps.work.childWorkOpen)()
  const owes = () =>
    !repickApplies &&
    (structuredAgentSessionChildHasOpenWork(
      { ...deps.work, childWorkOpen: childWorkBlocks },
      work
    ) ||
      (!spentAccount &&
        structuredAgentSessionChildOwesWakeUp(facts.newestTurnCompletedAt, deps.work.childWork())))
  if (owes()) {
    return
  }
  // Says why, so an agent replaced instead of changed live can be traced.
  deps.logger.warn('replacing an outgrown agent', { scope: 'outgrown-child', sessionId, reason })
  if (repickApplies) {
    // The pick cuts owed work, so writes since the read do not keep the old agent.
    await stopOutgrown(sessionId, deps, () => session.child === child && !child.close)
    if (session.child !== child || child.close) {
      deps.accountRepick?.settle()
    }
    return
  }
  // A wake-up or provider write after the work read is new work the stop must not cut.
  await stopOutgrown(sessionId, deps, () => unchanged() && !owes())
}

function stopOutgrown(
  sessionId: string,
  deps: Pick<
    Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2],
    'stopAgent' | 'logger'
  >,
  onlyIf?: () => boolean
): Promise<void> {
  return deps.stopAgent(sessionId, onlyIf).catch((error: unknown) =>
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
