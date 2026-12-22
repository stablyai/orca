import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import type { AgentMessageTarget } from './agent-message-target'
import {
  isStructuredSessionStarting,
  resolveStructuredMessageDelivery,
  resolveStructuredSessionTab
} from './structured-message-delivery'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'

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
    return sendNotesToActiveAgentSession({
      worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
  }
  // A chat's unsent text belongs in its composer; this path only sends to it.
  if (!submit) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const resolved = resolveStructuredSessionTab(worktreeId, target.sessionId)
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
  const deliveryOrPromise = resolveStructuredMessageDelivery(
    worktreeId,
    target.sessionId,
    resolved.tab,
    resolved.runtime
  )
  const decision =
    deliveryOrPromise instanceof Promise ? await deliveryOrPromise : deliveryOrPromise
  if (decision.kind === 'not-writable') {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  if (decision.kind === 'not-ready') {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const sent = sendStructuredAgentSessionMessage({
    sessionId: target.sessionId,
    target: decision.runtime,
    text: prompt,
    callerKeepsText: true,
    ...(decision.delivery ? { delivery: decision.delivery } : {})
  })
  // The chat's own send is still out: the notes wait, as its composer would.
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  return outcome === 'recorded'
    ? { status: 'sent' }
    : outcome === 'unconfirmed'
      ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
      : { status: 'not-writable', code: 'session-send-refused' }
}
