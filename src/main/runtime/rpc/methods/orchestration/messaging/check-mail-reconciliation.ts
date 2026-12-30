import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { MailTaker } from '../../../../orchestration/db/messages/mail-taker'
import type { StructuredMailSendRow } from '../../../../orchestration/db/messages/structured-mail-send-store'
import type {
  MailboxDeliveryBatch,
  MailboxDeliveryParams
} from '../../../../orchestration/db/messages/role-mailbox-delivery'
import { resetRunMailboxAudienceCache } from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { withdrawOwedQuestionAnswers } from '../../../../orchestration/db/owner-messages/owner-answer-withdrawal'
import { settleStructuredMailAttempt } from '../../../../orchestration/mailbox/structured-mail/structured-mail-custody'
import { createStructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { reconcileLifecycleMessage } from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredMailSourceHold } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-mail-sources'
import type { JournalMailObservation } from '../../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { MessageWake } from '../../../../orchestration/mailbox/runtime-message-waiters'
import { ORCHESTRATION_MAIL_RECONCILIATION_TIMEOUT_MS } from '../../../../../../shared/orchestration/orchestration-timing-budgets'

const UNKNOWN_MAIL: JournalMailObservation = {
  epoch: '',
  state: { kind: 'unreadable' },
  body: null,
  withdrawal: 'unknown'
}
class ChangedMailReservation extends Error {}
/** Running checks by the unfinished Delivery they share; one left by an earlier check is not here. */
const checksByClaim = new Map<string, number>()

function reservationSet(rows: readonly StructuredMailSendRow[]): string {
  const keys = rows.map((row) =>
    JSON.stringify([row.mailbox_handle, row.message_id, row.session_id, row.operation_id])
  )
  return keys.sort().join('\n')
}

/** One consuming invocation, including its later wake, owns one reconciliation allowance. */
export class CheckMailReconciliation {
  private readonly deadline = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly host = createStructuredMailboxPointerHost()

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly db: OrchestrationDb,
    /** Who this check hands the questions it reads to. */
    readonly taker: MailTaker,
    private readonly signal?: AbortSignal
  ) {
    withdrawOwedQuestionAnswers(db)
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.deadline.abort()
  }

  private assertCurrent(revalidate: () => void): void {
    if (this.signal?.aborted) {
      throw new Error('request_aborted')
    }
    revalidate()
  }

  private async within<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (!this.timer) {
      this.timer = setTimeout(
        () => this.deadline.abort(),
        ORCHESTRATION_MAIL_RECONCILIATION_TIMEOUT_MS
      )
      this.timer.unref?.()
    }
    const signal = AbortSignal.any([this.deadline.signal, ...(this.signal ? [this.signal] : [])])
    if (signal.aborted) {
      return undefined
    }
    let aborted: (() => void) | undefined
    const stopped = new Promise<undefined>((resolve) => {
      aborted = () => resolve(undefined)
      signal.addEventListener('abort', aborted, { once: true })
    })
    try {
      // An admitted writer remains owned by its queue after this caller's allowance expires.
      return await Promise.race([operation().catch(() => undefined), stopped])
    } finally {
      if (aborted) {
        signal.removeEventListener('abort', aborted)
      }
    }
  }

  private async reconcile<T>(args: {
    selected: readonly MessageRow[]
    direct: boolean
    revalidate: () => void
    claimId?: string
    finalize: (messages: MessageRow[]) => T
    commit?: (take: () => T) => T
  }): Promise<T> {
    await this.within(() => Promise.resolve())
    this.assertCurrent(args.revalidate)
    const ids = args.selected.map((message) => message.id)
    const selectedById = new Map(args.selected.map((message) => [message.id, message]))
    for (;;) {
      this.assertCurrent(args.revalidate)
      const attempts = this.db.structuredMailSends.getStructuredMailSendsForMessages(ids)
      const observedSet = reservationSet(attempts)
      let hold: StructuredMailSourceHold | undefined
      const observations: JournalMailObservation[] = []
      try {
        // Messages folded into one card share its operation: withdraw and observe each card once,
        // and read its one observation for every message on it.
        const cardOf = (attempt: (typeof attempts)[number]) =>
          `${attempt.session_id}\0${attempt.operation_id}`
        const cards = [...new Map(attempts.map((attempt) => [cardOf(attempt), attempt])).values()]
        for (const attempt of cards) {
          await this.within(() => this.host.withdraw(attempt.session_id, attempt.operation_id))
          this.assertCurrent(args.revalidate)
        }
        const cardObservations: JournalMailObservation[] = []
        const source = getStructuredAgentSessionHost()
        if (args.direct && source && attempts.length) {
          const signal = AbortSignal.any([
            this.deadline.signal,
            ...(this.signal ? [this.signal] : [])
          ])
          hold = await this.within(() => source.reads.holdMailSources(cards, signal))
          this.assertCurrent(args.revalidate)
          // The deadline may win just as acquisition returns; the aborted signal releases that hold.
          if (hold && !hold.current()) {
            hold.release()
            hold = undefined
          }
          for (const entry of hold?.observations ?? []) {
            cardObservations.push(entry.observation)
          }
        } else if (!args.direct) {
          for (const attempt of cards) {
            cardObservations.push(
              (await this.within(() => this.host.observeMail!(attempt))) ?? UNKNOWN_MAIL
            )
            this.assertCurrent(args.revalidate)
          }
        }
        const byCard = new Map(cards.map((attempt, at) => [cardOf(attempt), cardObservations[at]]))
        for (const attempt of attempts) {
          observations.push(byCard.get(cardOf(attempt)) ?? UNKNOWN_MAIL)
        }
        const take = () =>
          runLifecycleWriteTransaction(this.db.db, 'check_reconciled_mail', () => {
            this.assertCurrent(args.revalidate)
            const current = this.db.structuredMailSends.getStructuredMailSendsForMessages(ids)
            const sameReservations = reservationSet(current) === observedSet
            if (!sameReservations && !this.deadline.signal.aborted) {
              throw new ChangedMailReservation()
            }
            const evidenceCurrent =
              sameReservations &&
              !this.deadline.signal.aborted &&
              (!args.direct || source === getStructuredAgentSessionHost()) &&
              (!args.direct || (hold?.current() ?? attempts.length === 0))
            for (const original of args.selected) {
              const message = this.db.inbox.getMessageById(original.id)
              if (
                message &&
                !message.read &&
                message.to_handle === original.to_handle &&
                message.run_id === original.run_id
              ) {
                reconcileLifecycleMessage(this.db, message)
              }
            }
            if (evidenceCurrent) {
              attempts.forEach((attempt, index) => {
                const selected = selectedById.get(attempt.message_id)
                const currentMessage = this.db.inbox.getMessageById(attempt.message_id)
                if (
                  !selected ||
                  !currentMessage ||
                  currentMessage.read ||
                  currentMessage.to_handle !== selected.to_handle ||
                  currentMessage.run_id !== selected.run_id
                ) {
                  return
                }
                settleStructuredMailAttempt(
                  this.db,
                  attempt,
                  observations[index] ?? UNKNOWN_MAIL,
                  () =>
                    this.runtime.parts.mail.structuredSessionMail.owed(
                      attempt.session_id,
                      {
                        kind: 'agent',
                        senders: [],
                        orchestration: {
                          message: 'mail-notice',
                          mailbox: attempt.mailbox_handle,
                          dispatchId: null,
                          messages: [{ messageId: attempt.message_id, runId: '', from: '' }]
                        }
                      },
                      args.claimId
                    )
                )
              })
            }
            const messages = args.selected.flatMap((original) => {
              const current = this.db.inbox.getMessageById(original.id)
              return current &&
                !current.read &&
                current.to_handle === original.to_handle &&
                current.run_id === original.run_id
                ? [current]
                : []
            })
            return args.finalize(messages)
          })
        this.assertCurrent(args.revalidate)
        const taken = args.commit ? args.commit(take) : take()
        new Set(args.selected.map((message) => message.to_handle)).forEach((mailbox) =>
          this.runtime.parts.mail.mailReadFrom(mailbox)
        )
        return taken
      } catch (error) {
        if (!(error instanceof ChangedMailReservation)) {
          throw error
        }
      } finally {
        hold?.release()
      }
    }
  }

  async takeDirect<T>(args: {
    selected: MessageRow[]
    /** All the caller's mail that `selected` was taken from. */
    waiting: readonly MessageRow[]
    revalidate: () => void
    respond: (messages: MessageRow[]) => T
    record?: (response: T) => void
  }): Promise<T> {
    return this.reconcile({
      ...args,
      direct: true,
      finalize: (messages) => {
        this.db.inbox.markAsRead(
          messages.map((message) => message.id),
          this.taker
        )
        if (messages.length > 0) {
          this.db.inbox.markUnheldAsUndelivered(args.waiting.map((message) => message.id))
        }
        const response = args.respond(messages)
        args.record?.(response)
        return response
      }
    })
  }

  async takeRole(args: {
    mailbox: MailboxDeliveryParams
    revalidate: () => void
    respond: (
      batch: MailboxDeliveryBatch | undefined
    ) => NonNullable<MailboxDeliveryBatch['finalResponse']>
    record?: (response: NonNullable<MailboxDeliveryBatch['finalResponse']>) => void
    wake?: MessageWake
  }): Promise<MailboxDeliveryBatch | undefined> {
    this.assertCurrent(args.revalidate)
    const key = `${args.mailbox.mailboxHandle}:${args.mailbox.consumerGeneration}${args.mailbox.audienceScope ? `:${args.mailbox.audienceScope}` : ''}`
    const select = () => this.db.mailboxDeliveries.getOrCreateMailboxDelivery(args.mailbox)
    const claim = args.wake ? args.wake.claim(key, select) : select()
    if (!claim) {
      return undefined
    }
    const shared = args.wake?.final(key)
    if (shared) {
      args.record?.(args.respond(shared))
      return shared
    }
    const reconciled = this.reconcile<MailboxDeliveryBatch | undefined>({
      selected: claim.messages,
      direct: false,
      claimId: claim.delivery.id,
      revalidate: args.revalidate,
      commit: (take) => {
        const shared = args.wake?.final(key)
        if (shared) {
          args.record?.(args.respond(shared))
          return shared
        }
        const takeOrResetCache = () => {
          try {
            return take()
          } catch (error) {
            // `respond` may have cached this take's uncommitted reads; a changed reservation rolled back before it.
            if (!(error instanceof ChangedMailReservation)) {
              resetRunMailboxAudienceCache(this.db, args.mailbox.mailboxHandle)
            }
            throw error
          }
        }
        // Publish the shared result only after the take and its receipt have committed.
        return args.wake ? args.wake.share(key, takeOrResetCache) : takeOrResetCache()
      },
      finalize: (messages) => {
        const batch = this.db.mailboxDeliveries.finalizeMailboxDelivery({
          ...args.mailbox,
          claim,
          messages,
          taker: this.taker
        })
        if (batch) {
          batch.finalResponse = args.respond(batch)
        }
        if (batch) {
          args.record?.(args.respond(batch))
        }
        return batch
      }
    })
    return claim.replayed && !checksByClaim.has(claim.delivery.id)
      ? reconciled
      : this.releaseUntaken(claim.delivery.id, args, reconciled)
  }

  /** A check that ends before taking its claim has already withdrawn the chat's card: offer the mail again. */
  private async releaseUntaken<T>(
    id: string,
    args: { mailbox: MailboxDeliveryParams; revalidate: () => void },
    reconciled: Promise<T>
  ): Promise<T> {
    checksByClaim.set(id, (checksByClaim.get(id) ?? 0) + 1)
    let ended = false
    try {
      return await reconciled
    } catch (error) {
      try {
        this.assertCurrent(args.revalidate)
      } catch {
        ended = true
      }
      throw error
    } finally {
      const others = (checksByClaim.get(id) ?? 1) - 1
      if (others > 0) {
        checksByClaim.set(id, others)
      } else {
        checksByClaim.delete(id)
      }
      const { mailboxHandle } = args.mailbox
      const { mailboxDeliveries } = this.db
      // A mailbox has one outstanding Delivery at most, so this fences only the claim.
      if (
        ended &&
        others === 0 &&
        mailboxDeliveries.getOutstandingMailboxDelivery(mailboxHandle)?.id === id
      ) {
        mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(mailboxHandle)
        this.runtime.parts.mail.withdrawStaleChatMail([mailboxHandle])
        this.runtime.parts.mail.deliverPendingMessagesForHandle(mailboxHandle)
      }
    }
  }
}
