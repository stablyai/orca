import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { CURSOR_LOGIN_SELECTION } from './cursor-login-selection'
import { cursorQuotaRetryBlocks } from './cursor-quota-retry-blocks'
import { cursorQuotaRetryTurn, setCursorQuotaRetryPending } from './cursor-quota-retry-state'
import { getCursorAccountPool } from './cursor-account-pool-host'

/** One automatic retry of the prompt that just failed its included allowance. */
export async function noteCursorPromptSettled(input: {
  sessionId: string
  turnKey: string
  limited: boolean
  prompt: readonly unknown[]
}): Promise<void> {
  const pool = getCursorAccountPool()
  const turnKey = cursorQuotaRetryTurn(input.sessionId) ?? input.turnKey
  if (!input.limited) {
    await pool.clearRetry(input.sessionId)
    setCursorQuotaRetryPending(input.sessionId, null)
    return
  }
  const decision = await pool.onQuotaFailure(input.sessionId, turnKey)
  if (!decision.retry || !decision.nextId) {
    setCursorQuotaRetryPending(input.sessionId, null)
    return
  }
  setCursorQuotaRetryPending(input.sessionId, turnKey)
  try {
    await resend(input.sessionId, turnKey, input.prompt, decision.nextId)
  } catch {
    setCursorQuotaRetryPending(input.sessionId, null)
    await pool.clearRetry(input.sessionId)
    console.warn('[cursor-accounts] could not retry the Cursor call on the next account')
  }
}

async function resend(
  sessionId: string,
  turnKey: string,
  prompt: readonly unknown[],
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
  const moved = await moveChatsToSelectedAccount(
    host,
    'cursor',
    CURSOR_LOGIN_SELECTION,
    () => CURSOR_LOGIN_SELECTION.target() === nextId
  )
  if (!moved) {
    throw new Error('Could not retry the Cursor call.')
  }
  const blocks = await cursorQuotaRetryBlocks(prompt)
  if (CURSOR_LOGIN_SELECTION.target() !== nextId) {
    throw new Error('Could not retry the Cursor call.')
  }
  const fence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 0
  const message = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: `cursor-quota-retry:${turnKey}`,
    expectedRuntimeFence: fence,
    delivery: 'queue-if-active',
    body: { kind: 'message', role: 'user', blocks }
  })
  const sent = await host.send(
    { callerKey: 'cursor-account-pool' },
    { ...message, personsMessage: true }
  )
  if (sent.ok === false) {
    throw new Error('Could not retry the Cursor call.')
  }
}
