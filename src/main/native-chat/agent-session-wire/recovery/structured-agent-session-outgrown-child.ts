// Replace an outgrown child only when its provider needs acquisition to apply the current choice.

import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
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
  authRetired?: () => boolean
): Promise<boolean> {
  if (!child || child.phase === 'starting' || child.close) {
    return false
  }
  if (authRetired?.() === true) {
    return true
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

export type OutgrownAccountReleaseOutcome = 'released' | 'deferred' | 'skipped'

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
    isAccountSwitchKept?: (sessionId: string, fence: number) => boolean
    launchToolsChanged?: () => Promise<boolean>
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
): Promise<OutgrownAccountReleaseOutcome> {
  if (!session?.child) {
    return 'skipped'
  }
  const { child } = session
  const { accountSwitch } = deps
  if (accountSwitch) {
    if (
      deps.launchAuthRetired?.() !== true &&
      deps.isAccountSwitchKept?.(sessionId, child.fence) === true
    ) {
      return 'skipped'
    }
    // The account first: its lookup can wait on files while the provider opens work.
    if (
      !(await launchedUnderOtherAccount(
        child,
        deps.launchAccountHome,
        deps.launchAccountKey,
        deps.launchAuthRetired
      ))
    ) {
      return 'skipped'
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
    let stopped = false
    const stopSucceeded = await stopOutgrown(sessionId, deps, () => {
      if (unchanged() && !owes(work) && accountSwitch.committed()) {
        stopped = true
        return true
      }
      return false
    })
    return stopped && stopSucceeded
      ? 'released'
      : accountSwitch.committed()
        ? 'deferred'
        : 'skipped'
  }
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
              : !(
                    deps.launchAuthRetired?.() !== true &&
                    deps.isAccountSwitchKept?.(sessionId, child.fence) === true
                  ) &&
                  (await launchedUnderOtherAccount(
                    session.child,
                    deps.launchAccountHome,
                    deps.launchAccountKey,
                    deps.launchAuthRetired
                  ))
                ? 'account'
                : (await launchedWithOtherTools(session.child, deps.launchToolsChanged))
                  ? 'tools'
                  : null
  if (reason === null) {
    return 'skipped'
  }
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const work = await deps.work.currentWork()
  const spentAccount = reason === 'usage-limit' || reason === 'signed-out'
  const owes = () =>
    structuredAgentSessionChildHasOpenWork(deps.work, work) ||
    (!spentAccount &&
      structuredAgentSessionChildOwesWakeUp(facts.newestTurnCompletedAt, deps.work.childWork()))
  if (owes()) {
    return 'deferred'
  }
  // Says why, so an agent replaced instead of changed live can be traced.
  deps.logger.warn('replacing an outgrown agent', { scope: 'outgrown-child', sessionId, reason })
  // A wake-up or provider write after the work read is new work the stop must not cut.
  let stopped = false
  const stopSucceeded = await stopOutgrown(sessionId, deps, () => {
    if (unchanged() && !owes()) {
      stopped = true
      return true
    }
    return false
  })
  return stopped && stopSucceeded ? 'released' : 'deferred'
}

function stopOutgrown(
  sessionId: string,
  deps: Pick<
    Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2],
    'stopAgent' | 'logger'
  >,
  onlyIf?: () => boolean
): Promise<boolean> {
  return deps.stopAgent(sessionId, onlyIf).then(
    () => true,
    (error: unknown) => {
      deps.logger.warn('replacing an outgrown agent failed', {
        scope: 'outgrown-child',
        sessionId,
        error
      })
      return false
    }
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

export class KeptAccountChildGuard {
  private readonly kept = new Map<string, { provider: string; fence: number }>()
  get size(): number {
    return this.kept.size
  }
  keep = (sessionId: string, fence: number, provider = 'claude'): void =>
    void this.kept.set(sessionId, { provider, fence })
  release = (sessionId: string): void => void this.kept.delete(sessionId)
  releaseProvider = (provider: string): void =>
    this.kept.forEach((e, id) => e.provider === provider && this.kept.delete(id))
  clear = (): void => this.kept.clear()
  isKept(sessionId: string, fence: number): boolean {
    const entry = this.kept.get(sessionId)
    if (!entry) {
      return false
    }
    if (entry.fence !== fence) {
      this.kept.delete(sessionId)
      return false
    }
    return true
  }
}

export const manualAccountSwitchKeepGuard = new KeptAccountChildGuard()
const stagedSwitches = new Map<string, number>()

export async function withStagedManualAccountSwitch<T>(
  provider: string,
  task: () => Promise<T>
): Promise<T> {
  stagedSwitches.set(provider, (stagedSwitches.get(provider) ?? 0) + 1)
  try {
    return await task()
  } finally {
    const n = (stagedSwitches.get(provider) ?? 1) - 1
    if (n <= 0) {
      stagedSwitches.delete(provider)
    } else {
      stagedSwitches.set(provider, n)
    }
  }
}

export const isStagedManualAccountSwitchActive = (provider: string): boolean =>
  (stagedSwitches.get(provider) ?? 0) > 0
