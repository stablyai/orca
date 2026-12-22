// The bridge's tools over Orca's own mail: the send and reply are the runtime's, so its caller checks
// and receipts hold, with the person's approval placed inside the receipt. A cancelled message then
// leaves no row, and a retry of a sent one returns its receipt and asks nobody.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { botOfAddress, parseBotAddress } from '../../../shared/bot-roster'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ApprovalOutcome, OrchestrationBridgeApprovals } from './orchestration-bridge-approval'
import {
  who,
  type OrchestrationBridgeAudit,
  type OrchestrationBridgeAuditEvent
} from './orchestration-bridge-audit'
import { dispatchApproved } from './orchestration-bridge-dispatch'
import type { OrchestrationBridgeGrant } from './orchestration-bridge-grants'
import type { OrchestrationBridgePolicy } from './orchestration-bridge-policy'
import { sendOnceQuestion } from './orchestration-bridge-question'
import {
  approvalDigest,
  BotAddress,
  BridgeRefusal,
  ListBotsInput,
  parsed,
  ReplyMessageInput,
  SendMessageInput,
  sha256Hex,
  type BridgeErrorCode
} from './orchestration-bridge-schemas'
import {
  OrchestrationBridgeTargets,
  unavailableMessage,
  type BridgeTarget
} from './orchestration-bridge-targets'

const REFUSED_APPROVALS: Record<
  Exclude<ApprovalOutcome, 'sent_once'>,
  [code: BridgeErrorCode, message: string]
> = {
  cancelled: ['approval_cancelled', 'The person chose Cancel, so nothing was sent.'],
  timeout: ['approval_timeout', 'Nobody approved the message in time, so nothing was sent.'],
  disconnected: ['client_disconnected', 'The request ended before approval, so nothing was sent.'],
  unavailable: [
    'approval_unavailable',
    'Orca has no visible window to ask for approval in, so nothing was sent.'
  ],
  cooling_down: [
    'approval_cooling_down',
    'The last messages from this chat were not approved, so it may not ask again for a few minutes. Nothing was sent.'
  ],
  pending_other: [
    'approval_pending',
    'Another message from this chat is waiting for approval, so this one was not sent.'
  ]
}

const Receipt = lazyZodSchema(() =>
  z.object({
    message: z.object({ id: z.string(), thread_id: z.string().nullish() }).optional(),
    duplicate: z.boolean().optional()
  })
)

type Mutation = {
  operation: 'send' | 'reply'
  requestId: string
  type: string
  subject: string
  body: string
  /** Read again after approval: the bot, the policy or the session may have changed meanwhile. */
  target: () => Promise<BridgeTarget>
  params: (target: BridgeTarget) => Record<string, unknown>
}

export type OrchestrationBridgeOperationsDeps = {
  runtime: OrcaRuntimeService
  approvals: OrchestrationBridgeApprovals
  audit: OrchestrationBridgeAudit
  policy: () => Promise<OrchestrationBridgePolicy>
  workspacesRoot: () => string
  /** Throws unless the grant's session may message bots right now. */
  assertMayAct: (grant: OrchestrationBridgeGrant) => void
}

export class OrchestrationBridgeOperations {
  private readonly targets: OrchestrationBridgeTargets

  constructor(private readonly deps: OrchestrationBridgeOperationsDeps) {
    this.targets = new OrchestrationBridgeTargets(deps)
  }

  async call(
    grant: OrchestrationBridgeGrant,
    tool: string,
    input: unknown,
    signal: AbortSignal
  ): Promise<unknown> {
    switch (tool) {
      case 'orca_list_bots':
        parsed(ListBotsInput, input)
        return await this.listBots(grant)
      case 'orca_send_message':
        return await this.send(grant, input, signal)
      case 'orca_reply_message':
        return await this.reply(grant, input, signal)
      default:
        throw new BridgeRefusal('invalid_argument', 'There is no such tool.')
    }
  }

  private async listBots(grant: OrchestrationBridgeGrant): Promise<unknown> {
    this.deps.assertMayAct(grant)
    const { bots } = this.deps.runtime
    const roster = bots.enabled() ? await bots.roster() : []
    const listed: Record<string, unknown>[] = []
    for (const { name, specialty, paused } of roster) {
      const address = `bot:${name}`
      if (BotAddress.safeParse(address).success && (await this.targets.ruleFor(grant, name))) {
        listed.push({ name, address, purpose: specialty, ...(paused ? { paused } : {}) })
      }
    }
    await this.record({
      eventId: randomUUID(),
      ...who(grant),
      operation: 'list',
      outcome: 'completed'
    })
    return { bots: listed }
  }

  private async send(
    grant: OrchestrationBridgeGrant,
    input: unknown,
    signal: AbortSignal
  ): Promise<unknown> {
    const message = parsed(SendMessageInput, input)
    const { threadId } = message
    return await this.mutate(
      grant,
      {
        operation: 'send',
        requestId: message.requestId,
        type: message.type,
        subject: message.subject,
        body: message.body,
        target: async () => {
          const target = await this.targets.allowedBot(
            grant,
            botOfAddress(this.deps.runtime.bots.list(), parseBotAddress(message.to) ?? '')
          )
          if (threadId !== undefined && !this.targets.isInThread(grant, threadId)) {
            throw unavailableMessage()
          }
          return target
        },
        params: ({ bot }) => ({
          to: `bot:${bot.id}`,
          type: message.type,
          subject: message.subject,
          body: message.body,
          ...(threadId === undefined ? {} : { threadId })
        })
      },
      signal
    )
  }

  private async reply(
    grant: OrchestrationBridgeGrant,
    input: unknown,
    signal: AbortSignal
  ): Promise<unknown> {
    const { messageId, body, requestId } = parsed(ReplyMessageInput, input)
    const subject = (): string =>
      this.deps.runtime.getOrchestrationDb().getMessageById(messageId)?.subject ?? ''
    return await this.mutate(
      grant,
      {
        operation: 'reply',
        requestId,
        type: 'reply',
        subject: subject(),
        body,
        target: () => this.targets.replyTarget(grant, messageId),
        params: () => ({ id: messageId, body })
      },
      signal
    )
  }

  private async mutate(
    grant: OrchestrationBridgeGrant,
    of: Mutation,
    signal: AbortSignal
  ): Promise<unknown> {
    const event: Omit<OrchestrationBridgeAuditEvent, 'outcome'> = {
      eventId: randomUUID(),
      ...who(grant),
      operation: of.operation,
      requestId: of.requestId,
      messageType: of.type,
      subjectSha256: sha256Hex(of.subject),
      bodySha256: sha256Hex(of.body),
      bodyBytes: Buffer.byteLength(of.body, 'utf8')
    }
    const digestFor = ({ bot }: BridgeTarget): string =>
      approvalDigest({ sessionId: grant.sessionId, resolvedTo: `bot:${bot.name}`, ...of })
    let authorized = false
    let newestBefore: number | null = null
    try {
      this.deps.assertMayAct(grant)
      const target = await of.target()
      event.resolvedTo = `bot:${target.bot.name}`
      event.policyRuleId = target.ruleId
      const live = AbortSignal.any([signal, grant.signal])
      newestBefore = this.targets.newestMessage()
      const digest = digestFor(target)
      /** The disk is read first, so nothing can change between the last checks and what follows. */
      const stillAllowed = async (): Promise<void> => {
        const now = await of.target()
        this.deps.assertMayAct(grant)
        this.targets.assertTakesMail(now)
        if (now.bot.id !== target.bot.id || digestFor(now) !== digest) {
          throw approvalOutdated()
        }
        if (live.aborted) {
          throw new BridgeRefusal('client_disconnected', 'The request ended, so nothing was sent.')
        }
      }
      const approve = async (): Promise<void> => {
        this.targets.assertTakesMail(target)
        const approval = await this.deps.approvals.request(
          {
            sessionId: grant.sessionId,
            digest,
            question: sendOnceQuestion(grant, target, of)
          },
          live
        )
        event.approvalOutcome = approval.outcome
        event.approvalDurationMs = approval.durationMs
        if (approval.outcome !== 'sent_once') {
          throw new BridgeRefusal(...REFUSED_APPROVALS[approval.outcome])
        }
        await stillAllowed()
        if (!approval.consume(digest)) {
          throw approvalOutdated()
        }
        await this.record({ ...event, outcome: 'authorized' })
        // Writing the log took time, in which any of it may have changed.
        await stillAllowed()
        authorized = true
      }
      const receipt = Receipt.parse(
        await dispatchApproved(this.deps.runtime, grant, {
          operation: of.operation,
          requestId: of.requestId,
          params: of.params(target),
          approve,
          signal: live
        })
      )
      event.messageId = receipt.message?.id
      await this.recordAfterEffect({
        ...event,
        outcome: receipt.duplicate ? 'duplicate' : authorized ? 'completed' : 'replayed'
      })
      return {
        messageId: receipt.message?.id ?? null,
        threadId: receipt.message?.thread_id ?? null,
        to: event.resolvedTo,
        ...(receipt.duplicate ? { duplicate: true } : {})
      }
    } catch (error) {
      const cause =
        error instanceof BridgeRefusal
          ? error
          : new BridgeRefusal('send_failed', 'Orca could not send the message.')
      // `send_failed` before any yes here can be a retry that joined the approved call.
      const mayHaveSent =
        newestBefore !== null &&
        (authorized || cause.code === 'send_failed') &&
        this.targets.mayHaveStored(of.body, newestBefore)
      const refusal = mayHaveSent
        ? new BridgeRefusal(
            'outcome_unknown',
            'Orca failed after the person approved, and the bot may already have the message. Do not send it again.'
          )
        : cause
      await this.recordAfterEffect({
        ...event,
        outcome: refusal.code === 'outcome_unknown' ? 'unknown' : 'refused',
        errorCode: refusal.code
      })
      throw refusal
    }
  }

  private async record(event: OrchestrationBridgeAuditEvent): Promise<void> {
    try {
      await this.deps.audit(event)
    } catch {
      throw new BridgeRefusal(
        'audit_unavailable',
        'Orca could not write its audit log, so nothing was done.'
      )
    }
  }

  /** The outcome is settled by now, so a failed write must not report it as something else. */
  private async recordAfterEffect(event: OrchestrationBridgeAuditEvent): Promise<void> {
    try {
      await this.deps.audit(event)
    } catch {
      console.warn('[orchestration-bridge] could not write the audit log')
    }
  }
}

const approvalOutdated = (): BridgeRefusal =>
  new BridgeRefusal('not_allowed', 'The approval no longer matches, so nothing was sent.')
