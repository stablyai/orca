import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { StructuredMailStartRetry } from './structured-mail-start-retry'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const row = { mailbox_handle: 'm', message_id: 'x', session_id: SESSION, minted_at_ms: 0 }

afterEach(() => {
  vi.useRealTimers()
})

it('ends a refused retry timer on a final refusal and lets a ready mark release only within its race window', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const retry = new StructuredMailStartRetry(() => {})
  retry.scheduleRefused('mailbox', SESSION)
  expect(vi.getTimerCount()).toBe(1)
  retry.scheduleRefused('mailbox', SESSION, true)
  expect(vi.getTimerCount()).toBe(0)

  const rechecks: string[] = []
  const marked = new StructuredMailStartRetry((mailbox) => rechecks.push(mailbox), undefined, {
    agentReady: () => true
  })
  marked.statusEdge(SESSION, true)
  vi.setSystemTime(Date.now() + 61_000)
  marked.forMailbox('m', SESSION)?.final([{ ...row, operation_id: 'old' }])
  // The per-chat index of final holds goes with the mailbox's state.
  marked.forget('m')
  const indexed = (marked as unknown as { finalMailboxes: Map<string, unknown> }).finalMailboxes
    .size
  marked.statusEdge(SESSION, true)
  marked.forMailbox('m', SESSION)?.final([{ ...row, operation_id: 'new' }])
  expect([indexed, rechecks]).toEqual([0, ['m']])
})
