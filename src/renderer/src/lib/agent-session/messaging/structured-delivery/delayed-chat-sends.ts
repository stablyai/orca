import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  structuredAgentSessionSendBody,
  type DelayedChatTarget
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  type DelayedChatSend,
  chatSendTimers,
  publishStructuredAgentSessionSends,
  structuredAgentSessionSendsHeld
} from '../structured-agent-session-pending-sends'
import { handBackStructuredAgentSessionMessage } from './structured-agent-session-message-hand-back'
import { sendStructuredAgentSessionMessage } from './structured-agent-session-message-sender'
import { installStructuredAgentSessionSendTeardown } from './structured-agent-session-send-runtime'

type Input = Parameters<typeof sendStructuredAgentSessionMessage>[0] & {
  delayed: DelayedChatTarget
}

export const MAX_CHAT_DELAY_SECONDS = 24 * 60 * 60

// The sender owns the timer across tab changes. It takes no place in the send chain until due.
export function scheduleChatSend(input: Input, delayMs: number): DelayedChatSend | null {
  const { sessionId, text, attachments = [], skills, delayed } = input
  if (
    !Number.isSafeInteger(delayMs) ||
    delayMs < 1000 ||
    delayMs > MAX_CHAT_DELAY_SECONDS * 1000 ||
    input.prepareAttachments ||
    structuredAgentSessionSendsHeld(sessionId)
  ) {
    return null
  }
  const id = createNonSecureContextUuid()
  const scheduledAt = Date.now()
  const dueAt = scheduledAt + delayMs
  const body = structuredAgentSessionSendBody(text, attachments, skills)
  const restore = () =>
    handBackStructuredAgentSessionMessage(
      sessionId,
      id,
      body,
      attachments.map((a) => a.connectionId ?? null),
      undefined,
      { independent: true, replyCustody: input.replyCustody?.() }
    )

  function take() {
    const timers = chatSendTimers(sessionId)
    if (!timers.includes(row)) {
      return false
    }
    clearTimeout(timeout)
    publishStructuredAgentSessionSends(sessionId, {
      timers: timers.filter((timer) => timer !== row)
    })
    return true
  }
  function returnUnsent() {
    restore()
    publishStructuredAgentSessionSends(sessionId, {
      notice: translate(
        'chatTimer.returned',
        'Delayed message returned to the composer. Review it before sending.'
      )
    })
  }
  function sendNow() {
    if (!take()) {
      return
    }
    if (
      !sendStructuredAgentSessionMessage({
        ...input,
        scheduledAt,
        delivery: delayed.turnId ? undefined : 'queue-if-active'
      })
    ) {
      returnUnsent()
    }
  }
  const row: DelayedChatSend = {
    id,
    text,
    dueAt,
    steer: Boolean(delayed.turnId),
    cancel: take,
    edit: () => take() && restore(),
    sendNow
  }
  const timeout = setTimeout(() => {
    // A laptop waking hours later should give back the draft, never start unexpected work.
    if (Date.now() - dueAt > 60_000) {
      if (take()) {
        returnUnsent()
      }
    } else {
      sendNow()
    }
  }, delayMs)
  installStructuredAgentSessionSendTeardown()
  publishStructuredAgentSessionSends(sessionId, {
    timers: [...chatSendTimers(sessionId), row].sort((a, b) => a.dueAt - b.dueAt)
  })
  return row
}
