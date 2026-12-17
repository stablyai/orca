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

export function identityOf(record: AgentSessionRecord): string {
  return JSON.stringify([
    record.provider,
    record.accountHome,
    record.location,
    record.options,
    record.permissionMode,
    record.sleptAt
  ])
}

export function createRetryWaves(
  pending: Map<string, RestartStartRetry>,
  retry: (wave: ReadonlyMap<string, RestartStartRetry>) => Promise<unknown>,
  cancel: (id: string) => void,
  logger: StructuredAgentSessionLogger
) {
  let dismissal = Promise.resolve()
  const running = new Set<Promise<void>>()
  const stopWaves = new AbortController()
  const track = (work: Promise<unknown>): Promise<void> => {
    const done = work.then(
      () => undefined,
      () => undefined
    )
    running.add(done)
    void done.finally(() => {
      running.delete(done)
    })
    return done
  }
  return {
    stopSignal: stopWaves.signal,
    abort: () => stopWaves.abort(),
    track,
    drain: async () => {
      while (running.size > 0) {
        await Promise.allSettled(running)
      }
    },
    dismissal: () => dismissal,
    dismissing(write: Promise<RecoveryDismissal>) {
      const settled = write.then((result) => {
        for (const { sessionId, teardownId } of result.removed ?? []) {
          if (pending.get(sessionId)?.teardownId === teardownId) {
            cancel(sessionId)
          }
        }
        return result
      })
      dismissal = settled.then(
        () => {},
        () => {}
      )
      return settled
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
      message:
        | string
        | Pick<AgentJournalSubmission, 'clientMessageId' | 'origin' | 'queuedMessageId'>
    ) {
      const ticket = pending.get(id)
      const messageId = typeof message === 'string' ? message : message.clientMessageId
      const queuedCardId = typeof message === 'string' ? undefined : hostQueuedCardId(message)
      return ticket?.admitted &&
        (ticket.retryId === messageId ||
          (queuedCardId !== undefined && ticket.retryId === queuedCardId))
        ? (ticket.account ?? undefined)
        : undefined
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
        if (stopWaves.signal.aborted) {
          return
        }
        released = track(
          retry(wave).catch(() => {
            logger.warn('retrying a restart batch failed', { scope: 'restart-start-retry' })
          })
        )
      }, delay)
      timer.unref?.()
      for (const [id, ticket] of wave) {
        ticket.withdraw = () => {
          if (!released) {
            wave.delete(id)
            if (!wave.size) {
              clearTimeout(timer)
            }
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
