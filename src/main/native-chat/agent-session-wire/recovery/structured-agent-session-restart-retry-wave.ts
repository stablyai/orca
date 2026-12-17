import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { hostQueuedCardId } from '../delivery/structured-agent-session-input-readiness'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRefusalReference } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { RestartAccountSnapshot } from '../../../antigravity/agy-restart-selection'
import {
  classifyDispatchRejection,
  mailRejectionRetry
} from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { ContinuationSubmission } from './structured-agent-session-continuation-verdict'
import type { RecoveryDismissal } from '../../../runtime/agent-session/records/agent-session-recovery-capsule-entries'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export type RestartStartRetry = {
  result: PromiseWithResolvers<boolean>
  attempt: number
  teardownId: string
  identity: string
  account?: AgentSessionAccountHome | null
  restartAccount?: RestartAccountSnapshot
  retryId?: string
  deferred?: boolean
  admitted?: boolean
  cancelled?: boolean
  fence?: number
  release?: () => void
  withdraw?: () => Promise<void> | undefined
  note?: () => Promise<void>
}

export function identityOf(r: AgentSessionRecord): string {
  const { provider, accountHome, location, options, permissionMode, sleptAt } = r
  return JSON.stringify([provider, accountHome, location, options, permissionMode, sleptAt])
}

export function createRetryWaves(
  pending: Map<string, RestartStartRetry>,
  retry: (wave: ReadonlyMap<string, RestartStartRetry>) => Promise<unknown>,
  cancel: (id: string) => void,
  logger: StructuredAgentSessionLogger
) {
  let dismissal = Promise.resolve()
  const running = new Set<Promise<void>>()
  const fences = new Map<string, { id: string; account: AgentSessionAccountHome }>()
  const stopWaves = new AbortController()
  const settle = () => undefined
  const track = (work: Promise<unknown>): Promise<void> => {
    const done = work.then(settle, settle)
    running.add(done)
    return (void done.finally(() => running.delete(done)), done)
  }
  return {
    stopSignal: stopWaves.signal,
    abort: () => (stopWaves.abort(), void fences.clear()),
    fence: (id: string, retryId: string, account: AgentSessionAccountHome) =>
      void fences.set(retryId, { id, account }),
    unfence: (retryId: string) => void fences.delete(retryId),
    track,
    drain: async () => {
      while (running.size > 0) {
        await Promise.allSettled(running)
      }
    },
    dismissal: () => dismissal,
    dismissing(write: Promise<RecoveryDismissal>) {
      const settled = write.then((r) => {
        for (const { sessionId, teardownId } of r.removed ?? []) {
          if (pending.get(sessionId)?.teardownId === teardownId) {
            cancel(sessionId)
          }
        }
        return r
      })
      return ((dismissal = settled.then(settle, settle)), settled)
    },
    takeOver(
      tickets: Map<string, RestartStartRetry>,
      sessionIds: readonly string[] | undefined,
      eligible: (id: string) => boolean,
      exhausted: number
    ) {
      const releases = new Set<Promise<void>>()
      // Claim before any reads so a competing window cannot reserve the same failure.
      for (const id of sessionIds ?? pending.keys()) {
        const ticket = pending.get(id)
        if (!ticket?.withdraw || !eligible(id)) {
          continue
        }
        const release = ticket.withdraw()
        const manual = {
          ...ticket,
          withdraw: undefined,
          restartAccount: undefined,
          attempt: exhausted
        }
        if (release) {
          const early = Promise.withResolvers<void>()
          ticket.release = early.resolve
          releases.add(Promise.race([early.promise, release]))
        }
        pending.set(id, manual)
        tickets.set(id, manual)
      }
      return {
        requested: sessionIds?.filter((id) => !pending.has(id) || tickets.has(id)),
        released: releases.size ? Promise.all(releases) : undefined
      }
    },
    retryAccount(
      id: string,
      msg: string | Pick<AgentJournalSubmission, 'clientMessageId' | 'origin' | 'queuedMessageId'>
    ) {
      const [msgId, cardId] =
        typeof msg === 'string' ? [msg, undefined] : [msg.clientMessageId, hostQueuedCardId(msg)]
      const hit = fences.get(msgId) ?? (cardId !== undefined ? fences.get(cardId) : undefined)
      return hit?.id === id ? hit.account : undefined
    },
    started(id: string) {
      const ticket = pending.get(id)
      if (ticket?.withdraw) {
        ticket.result.resolve(true)
        cancel(id)
      }
    },
    schedule(wave: Map<string, RestartStartRetry>, delay: number) {
      if (stopWaves.signal.aborted) {
        return
      }
      let released: Promise<void> | undefined
      const timer = setTimeout(() => {
        if (!stopWaves.signal.aborted) {
          released = track(
            retry(wave).catch(() =>
              logger.warn('retrying a restart batch failed', { scope: 'restart-start-retry' })
            )
          )
        }
      }, delay)
      timer.unref?.()
      for (const [id, ticket] of wave) {
        ticket.withdraw = () => {
          if (!released && wave.delete(id) && !wave.size) {
            clearTimeout(timer)
          }
          return released
        }
        pending.set(id, ticket)
      }
    }
  }
}

const actionRequired = new Set([
  'conversationOpenElsewhere',
  'accountSwitchInProgress',
  'agentSwitchFailed',
  'queueFull'
])

export function retryableStart(
  submission: ContinuationSubmission,
  refusal?: AgentSessionRefusalReference
): boolean {
  if (
    refusal?.code === 'agent_session_operation_invalid' &&
    refusal.details?.reason === 'attachFailed' &&
    refusal.details.agentInstallation
  ) {
    return false
  }
  const rejected = {
    ...submission,
    dispatchState: 'rejected' as const,
    reason: submission.reason ?? null
  }
  return (
    submission.dispatchState === 'rejected' &&
    submission.handoverRecorded === true &&
    submission.handedOverAt === undefined &&
    mailRejectionRetry(rejected).retryable === true &&
    !actionRequired.has(classifyDispatchRejection(rejected).kind ?? '')
  )
}
