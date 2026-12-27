// Replace an outgrown child only when its provider needs acquisition to apply the current choice.

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { USER_MESSAGE_SOURCE } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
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
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  childLaunchAccount,
  launchedOffPickedAccount,
  launchedUnderOtherAccount
} from './structured-agent-session-child-launch-account'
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

export type OutgrownAccountSwitchOutcome = 'current' | 'retired' | 'deferred'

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
    keepChild?: boolean
    accountReplaced?: (override?: 'spent') => void
    launchAuthRetired?: () => boolean
    launchAuthSwitched?: () => boolean
    launchToolsChanged?: () => Promise<boolean>
    launchCliOutdated?: () => Promise<boolean>
    /** The chat's own account pick made since the last send; a picked account replaces the agent
     *  even while it owes work, so no prompt after the pick runs on the old account. It stays
     *  pending until the agent is known to run on the picked account. `latest` is false once a
     *  newer pick replaced it. */
    accountRepick?: { pending: () => boolean; latest: () => boolean; settle: () => void }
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
  const repicked = deps.accountRepick?.pending() === true
  const onOtherAccount = repicked ? launchedOffPickedAccount : launchedUnderOtherAccount
  const facts = await session.journal.reads.outgrownChild({
    fence: child.fence,
    launchFence: deps.runLaunchFence,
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
              : (await onOtherAccount(
                    session.child,
                    deps.launchAccountHome,
                    deps.launchAccountKey,
                    deps.launchAuthRetired,
                    // A person's own pick outranks keeping the agent on its account.
                    deps.keepChild && !repicked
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
        (await launchedOffPickedAccount(
          session.child,
          deps.launchAccountHome,
          deps.launchAccountKey,
          deps.launchAuthSwitched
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
    return 'deferred'
  }
  // Says why, so an agent replaced instead of changed live can be traced.
  deps.logger.warn('replacing an outgrown agent', { scope: 'outgrown-child', sessionId, reason })
  if (repickApplies) {
    // The pick cuts owed work, so writes since the read do not keep the old agent.
    // A newer pick may want this very agent, so only the latest one stops it.
    await stopOutgrown(
      sessionId,
      deps,
      () => session.child === child && !child.close && deps.accountRepick?.latest() === true
    )
    if (session.child !== child || child.close) {
      deps.accountRepick?.settle()
    }
    return session.child === child ? 'deferred' : 'retired'
  }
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
