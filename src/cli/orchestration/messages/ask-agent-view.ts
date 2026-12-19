import {
  describeUnresumableAskTimeout,
  orchestrationAskOutcome,
  resumableAskTimeoutId,
  type OrchestrationAskOutcome
} from '../../../shared/orchestration/mailbox/orchestration-ask-outcome'
import { renderCommand } from '../recovery/orchestration-mutation-recovery'
import { resolveOrchestrationCliExecutable } from '../recovery/orchestration-recovery-command'
import type { LegacyCompatibilityResult } from '../../../shared/orchestration/mailbox/orchestration-check-output'
import type { OrchestrationAgentView } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'

export type AskResult = {
  answer: string | null
  messageId: string | null
  threadId: string
  timedOut: boolean
  timeoutMs?: number
  cancelled?: boolean
  connectionLost?: boolean
  answerMessageId?: string | null
  pending?: boolean
  /** Why no answer came: the question went unanswered, and what to do now. */
  told?: 'unanswered' | 'dropped'
  notice?: string | null
  next?: string
  legacyCompatibility?: LegacyCompatibilityResult
}

type AskFields = OrchestrationAskOutcome & {
  answer?: string
  messageId: string | null
  threadId?: string
  timedOut?: true
  timeoutMs?: number
  cancelled?: true
  connectionLost?: true
  told?: 'unanswered' | 'dropped'
  notice?: string
  next?: string
}

export function askView(args: {
  from: string | undefined
  dispatchCapability: string | undefined
  timeoutMs: number
}): OrchestrationAgentView<AskResult, AskFields> {
  // Report the server's effective budget, which may be clamped below the requested timeout.
  const waitedMs = (value: AskResult): number => value.timeoutMs ?? args.timeoutMs
  const resumeCommand = (value: AskResult): string | undefined => {
    const id = resumableAskTimeoutId(value)
    return id
      ? renderCommand([
          resolveOrchestrationCliExecutable(),
          'orchestration',
          'ask',
          // A session's resume is flagless: its injected id names it again.
          ...(args.from ? ['--from', args.from] : []),
          ...(args.dispatchCapability ? ['--dispatch-capability', args.dispatchCapability] : []),
          '--resume',
          id,
          '--timeout-ms',
          String(waitedMs(value))
        ])
      : undefined
  }
  return {
    fields: (value) => {
      const resume = resumeCommand(value)
      return {
        answer: value.answer ?? undefined,
        messageId: value.messageId,
        threadId: value.threadId && value.threadId !== value.messageId ? value.threadId : undefined,
        ...orchestrationAskOutcome(value),
        timedOut: value.timedOut ? true : undefined,
        timeoutMs: value.timedOut ? waitedMs(value) : undefined,
        cancelled: value.cancelled ? true : undefined,
        connectionLost: value.connectionLost ? true : undefined,
        told: value.told,
        notice: value.notice ?? undefined,
        next: resume
          ? `Resume waiting; do not ask again: ${resume}`
          : value.legacyCompatibility?.resumeRequired
            ? `Resume with: ${value.legacyCompatibility.resumeCommand}`
            : value.next
      }
    },
    text: (fields, value) =>
      fields.answer ??
      fields.notice ??
      withReceiptNext(askStatusLine(value, waitedMs(value)), fields),
    failure: (value) => {
      if (value.legacyCompatibility?.resumeRequired) {
        return {
          code: 'ask_resume_required',
          message: `Question ${value.messageId} was committed; resume it to wait for the answer.`,
          exitCode: 75
        }
      }
      if (value.timedOut) {
        const resume = resumeCommand(value)
        return {
          code: 'ask_timeout',
          message: resume
            ? `ask timeout after ${waitedMs(value)}ms; question ${value.messageId} is still pending. Resume waiting; do not ask again: ${resume}`
            : describeUnresumableAskTimeout(value, waitedMs(value))
        }
      }
      return value.cancelled
        ? {
            code: value.connectionLost ? 'ask_connection_closed' : 'ask_cancelled',
            message: `ask ${value.connectionLost ? 'connection closed' : 'cancelled'} (question ${value.messageId})`
          }
        : undefined
    }
  }
}

function askStatusLine(value: AskResult, waitedMs: number): string {
  if (orchestrationAskOutcome(value).outcome === 'pending') {
    return `Question ${value.messageId} sent.`
  }
  if (value.legacyCompatibility?.resumeRequired) {
    return `Question ${value.messageId} committed.`
  }
  if (value.timedOut) {
    const id = resumableAskTimeoutId(value)
    return id
      ? `Question ${id} is still pending after ${waitedMs}ms.`
      : describeUnresumableAskTimeout(value, waitedMs)
  }
  if (value.told) {
    return `Question ${value.messageId} went unanswered.`
  }
  return `Wait for question ${value.messageId} ${value.connectionLost ? 'lost its connection' : 'was cancelled'}.`
}
