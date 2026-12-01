import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { CURSOR_LOGIN_SELECTION } from './cursor-login-selection'
import { setCursorQuotaRetryPending } from './cursor-quota-retry-state'
import { getCursorAccountPool } from './cursor-account-pool-host'

/** One automatic retry of the prompt that just failed its included allowance. */
export async function noteCursorPromptSettled(input: {
  sessionId: string
  turnKey: string
  limited: boolean
  text: string
}): Promise<void> {
  const pool = getCursorAccountPool()
  if (!input.limited) {
    await pool.clearRetry(input.sessionId)
    setCursorQuotaRetryPending(input.sessionId, false)
    return
  }
  const decision = await pool.onQuotaFailure(input.sessionId)
  if (!decision.retry || !decision.nextId) {
    setCursorQuotaRetryPending(input.sessionId, false)
    return
  }
  setCursorQuotaRetryPending(input.sessionId, true)
  try {
    await resend(input.sessionId, input.turnKey, input.text, decision.nextId)
  } catch {
    setCursorQuotaRetryPending(input.sessionId, false)
    await pool.clearRetry(input.sessionId)
    console.warn('[cursor-accounts] could not retry the Cursor call on the next account')
  }
}

async function resend(
  sessionId: string,
  turnKey: string,
  text: string,
  nextId: string
): Promise<void> {
  const { getStructuredAgentSessionHost } =
    await import('../native-chat/agent-session-wire/host/structured-agent-session-registry')
  const { moveChatsToSelectedAccount } =
    await import('../native-chat/agent-session-wire/host/structured-agent-session-saved-account-switch')
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('Could not retry the Cursor call.')
  }
  await moveChatsToSelectedAccount(
    host,
    'cursor',
    CURSOR_LOGIN_SELECTION,
    () => CURSOR_LOGIN_SELECTION.target() === nextId
  )
  const fence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 0
  const body = (text.trim() || NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE).slice(0, 8000)
  const message = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: `cursor-quota-retry:${turnKey}`,
    expectedRuntimeFence: fence,
    delivery: 'queue-if-active',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: body }] }
  })
  const sent = await host.send(
    { callerKey: 'cursor-account-pool' },
    { ...message, personsMessage: true }
  )
  if (sent.ok === false) {
    throw new Error('Could not retry the Cursor call.')
  }
}
