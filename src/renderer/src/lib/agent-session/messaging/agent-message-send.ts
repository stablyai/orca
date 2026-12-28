import { useAppStore } from '@/store/index'
import {
  appendPendingSendCache,
  nextNativeChatPendingSendId
} from '@/store/native-chat/pending-sends/native-chat-pending-send-cache'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  reserveStructuredAgentSessionSend,
  sendStructuredAgentSessionMessage
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { structuredAgentSessionSendsHeld } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type {
  StructuredAgentSessionSendOutcome,
  StructuredAgentSessionSent
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import type { AgentMessageTarget } from './agent-message-target'
import {
  isStructuredSessionStarting,
  resolveStructuredMessageDelivery,
  resolveStructuredSessionTab
} from './structured-message-delivery'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'

function structuredSendOutcomeResult(
  outcome: StructuredAgentSessionSendOutcome
): ActiveAgentNotesSendResult {
  return outcome === 'recorded'
    ? { status: 'sent' }
    : outcome === 'unconfirmed'
      ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
      : { status: 'not-writable', code: 'session-send-refused' }
}

export async function sendMessageToAgent(args: {
  worktreeId: string
  target: AgentMessageTarget
  prompt: string
  /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
  submit?: boolean
}): Promise<ActiveAgentNotesSendResult> {
  const { target, worktreeId, submit = true } = args
  const prompt = args.prompt.trim()
  if (!prompt) {
    return { status: 'empty', code: 'empty' }
  }
  if (target.kind === 'terminal') {
    const paneKey = makePaneKey(target.tabId, target.leafId)
    // Read before the send, which can end this turn.
    const running = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    const sentAt = Date.now()
    const result = await sendNotesToActiveAgentSession({
      worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
    // The transcript has no row until the agent takes it, so its chat would show nothing.
    if (
      submit &&
      result.status === 'sent' &&
      running?.state === 'working' &&
      running.agentType &&
      running.turnStartedAt !== undefined
    ) {
      appendPendingSendCache(
        { paneKey, agent: running.agentType },
        {
          id: nextNativeChatPendingSendId(sentAt),
          text: prompt,
          sentAt,
          queuedDuringWorkingEpoch: running.turnStartedAt,
          outsideChat: true
        }
      )
    }
    return result
  }
  // A chat's unsent text belongs in its composer; this path only sends to it.
  if (!submit) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const resolved = resolveStructuredSessionTab(worktreeId, target.sessionId, target.otherWindow)
  if (!resolved) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  // A chat still starting takes no send yet: the notes wait, as its composer would.
  if (isStructuredSessionStarting(worktreeId, target.sessionId)) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const relaunched = relaunchFailedStructuredAgentSessionWithMessage(
    worktreeId,
    target.sessionId,
    prompt,
    { callerKeepsText: true }
  )
  if (relaunched) {
    const result = await relaunched
    return result.delivered
      ? { status: 'sent' }
      : result.unconfirmed
        ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
        : { status: 'not-writable', code: 'session-send-refused' }
  }
  if (structuredAgentSessionSendsHeld(target.sessionId)) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const deliveryOrPromise = resolveStructuredMessageDelivery(
    worktreeId,
    target.sessionId,
    resolved.tab,
    resolved.runtime,
    true,
    target.otherWindow
  )
  if (!(deliveryOrPromise instanceof Promise)) {
    if (deliveryOrPromise.kind === 'not-writable') {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    if (deliveryOrPromise.kind === 'not-ready') {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId: target.sessionId,
      target: deliveryOrPromise.runtime,
      text: prompt,
      callerKeepsText: true,
      ...(deliveryOrPromise.delivery ? { delivery: deliveryOrPromise.delivery } : {})
    })
    // The chat's own send is still out: the notes wait, as its composer would.
    if (!sent) {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    return structuredSendOutcomeResult(await sent.outcome)
  }
  // Claim a FIFO send slot before awaiting bot-list or capability lookups so later composer sends cannot overtake notes.
  const reservation = reserveStructuredAgentSessionSend({
    sessionId: target.sessionId,
    text: prompt,
    callerKeepsText: true
  })
  if (!reservation) {
    void deliveryOrPromise.catch(() => {})
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  let sent: StructuredAgentSessionSent | null = null
  try {
    const decision = await Promise.race([
      deliveryOrPromise.catch(() => ({ kind: 'not-writable' as const })),
      reservation.outcome.then(() => null)
    ])
    if (!decision || decision.kind === 'not-writable') {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    if (decision.kind === 'not-ready') {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    sent = reservation.send(
      decision.runtime,
      decision.delivery ? { delivery: decision.delivery } : undefined
    )
  } finally {
    if (!sent) {
      reservation.release()
    }
  }
  if (!sent) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  return structuredSendOutcomeResult(await sent.outcome)
}
