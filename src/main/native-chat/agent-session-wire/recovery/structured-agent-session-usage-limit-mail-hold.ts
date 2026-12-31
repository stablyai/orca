import { wakeStructuredMailQueue } from '../../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import { mailOnlyReleasedTurn } from '../../agent-session-journal/queued-messages/journal-domain-queue-pauses'
import { groupWaitOver } from './structured-agent-session-usage-limit-published'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { AUTO_CONTINUE_GRACE_MS } from '#shared/bots/core/bot-usage-limit-stop'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { eligibleAccountSwitchCut } from './structured-agent-session-switch-eligibility'
import { usageLimitAttributionBindingHolds } from './structured-agent-session-usage-limit-relaunch'
import {
  cutPredatesModelSwitch,
  usageLimitCutDisposition,
  isUsageLimitChatOpen,
  usageLimitAsleep,
  waitingForManualContinue,
  wholeAccountStillSpent
} from './structured-agent-session-usage-limit-disposition'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'

export function createUsageLimitMailHold(
  context: StructuredAgentSessionMutationContext,
  host: NonNullable<Parameters<typeof wakeStructuredMailQueue>[0]>
): NonNullable<UsageLimitSweepDeps['updateMailHold']> {
  const db = context.deps.journalDatabase
  const emptyCuts = new WeakSet<HostUsageLimitCut>()
  return (id, saved, cut, holds, attempts) => {
    const { store, usageLimitAutoContinue: auto } = context.deps
    // Settings and cancellation can change after a sweep, even before the next card is claimed.
    const binding = holds.attributionBinding(id)
    const key = attemptIdentity(cut)
    const manualDeps = { host: context.deps, now: context.now }
    let mailOnly = false
    const current = (sweep = false) => {
      mailOnly = false
      const now = context.now()
      const record = store.getRecord(id)
      const live = attempts.get(id)
      const attempt = live?.identity === key ? live : undefined
      // An unconfirmed final send may already have started the continuation.
      const sessionClear = () =>
        !attempt?.unconfirmed &&
        record?.location.executionHostId === store.hostId &&
        isUsageLimitChatOpen(store, id) &&
        !usageLimitAsleep(auto, record)
      const guardsClear = () =>
        sessionClear() && usageLimitAttributionBindingHolds(id, context.deps, binding)
      const continueEnded =
        usageLimitCutDisposition({
          cut,
          turnItemId: cut.turnItemId,
          continuable: auto?.isEnabled(record?.provider) !== false,
          cancel: record?.usageLimitContinueCancel,
          attempt
        }) === 'ended'
      // A continue still to come tries the new model first, so earlier cards keep their place.
      if (
        continueEnded &&
        cutPredatesModelSwitch(record, cut) &&
        !wholeAccountStillSpent(cut, now) &&
        !holds.readsSpent(id, now) &&
        sessionClear()
      ) {
        return true
      }
      const { turnEndedAt, resetsAt = 0 } = cut
      // No continue comes for a limit that names no reset or ended over a day ago: its mail gets one
      // try a while after the turn.
      if (
        now - resetsAt > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS &&
        !holds.schedulable(id, cut, now)
      ) {
        return (
          record !== null &&
          turnEndedAt !== undefined &&
          now > Math.max(turnEndedAt, resetsAt) + AUTO_CONTINUE_GRACE_MS &&
          guardsClear() &&
          !holds.readsSpent(id, now) &&
          (!eligibleAccountSwitchCut(
            context.deps,
            id,
            cut,
            auto?.isAutomaticAccountSwitchingOn?.(record?.provider) === true,
            () => false
          ) ||
            (auto?.earliestSwitchResetAt?.(record, now, turnEndedAt) === undefined &&
              auto?.automaticSwitchAdapters?.get(record.provider)?.idle() !== false))
        )
      }
      if (cut.resetsAt === undefined) {
        return false
      }
      // Queued mail never spends the one early try: its turn would start a new chain.
      const wait = { ...cut, resetsAt: cut.resetsAt, chain: Math.max(cut.chain, 1) }
      if (groupWaitOver(id, wait, holds, now)) {
        return true
      }
      const manual = Boolean(waitingForManualContinue(manualDeps, holds, id, cut))
      const eligible =
        (continueEnded ||
          (auto?.isAutomaticAccountSwitchingOn?.(record?.provider) !== true && manual)) &&
        guardsClear()
      if (!eligible) {
        return false
      }
      if (sweep) {
        holds.askForRelaunchRoom(id, cut, now)
      }
      mailOnly = manual
      return holds.ready(id, wait, now)
    }
    const release = () => {
      if (!current(true)) {
        return undefined
      }
      const only = mailOnly
      return {
        turnItemId: only ? mailOnlyReleasedTurn(cut.turnItemId) : cut.turnItemId,
        current: () => current() && mailOnly === only
      }
    }
    const wake = async (): Promise<boolean> => {
      try {
        let liveSession = context.sessions.get(id)
        if (!liveSession) {
          if (emptyCuts.has(saved) || !current(true)) {
            return false
          }
          const head = await db.readers.point({
            sessionId: id,
            operation: { kind: 'metadata' }
          })
          if (head.kind !== 'metadata' || head.queueWaitingCount === 0) {
            emptyCuts.add(saved)
            return false
          }
          if (!current(true)) {
            return false
          }
          liveSession = await host.conversation(id)
        }
        const queue = liveSession.journal.queuedMessages
        const previous = queue.releasedMailTurn
        queue.mailRelease = release()
        if (previous !== queue.mailRelease?.turnItemId && queue.waitingCount() !== 0) {
          host.queued.refresh(id)
          // The limit's end is the only news that comes for mail a restart holds behind it.
          if (
            queue.mailRelease &&
            (await queue.pauses()).some(({ reason }) => reason === 'restarted')
          ) {
            void wakeStructuredMailQueue(host, id, `orca_session_id:${id}`)
          }
          return Boolean(queue.mailRelease)
        }
        return false
      } catch (error) {
        context.deps.logger.warn('updating usage-limit mail hold failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
        return false
      }
    }
    try {
      const resetsAt = cut.resetsAt ?? cut.turnEndedAt ?? 0
      const session = context.sessions.get(id)
      if (!session) {
        if (emptyCuts.has(saved) || !current(true)) {
          return undefined
        }
        return { resetsAt, wake }
      }
      const queue = session.journal.queuedMessages
      const previous = queue.releasedMailTurn
      const next = release()
      if (!next) {
        queue.mailRelease = undefined
        if (previous !== undefined && queue.waitingCount() !== 0) {
          host.queued.refresh(id)
        }
        return undefined
      }
      if (previous === next.turnItemId || queue.waitingCount() === 0) {
        queue.mailRelease = next
        return undefined
      }
      return { resetsAt, wake }
    } catch (error) {
      context.deps.logger.warn('updating usage-limit mail hold failed', {
        scope: 'usage-limit-continue',
        sessionId: id,
        error
      })
      return undefined
    }
  }
}
