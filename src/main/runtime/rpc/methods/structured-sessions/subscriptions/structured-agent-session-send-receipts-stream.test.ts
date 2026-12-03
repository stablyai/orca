import { expect, it } from 'vitest'
import type { RpcContext } from '../../../core'
import { publishClaudeSendReceipt } from '../../../../../claude/structured/turns/claude-send-receipts'
import { STRUCTURED_AGENT_SESSION_SEND_RECEIPT_METHODS } from './structured-agent-session-send-receipts-stream'

const [method] = STRUCTURED_AGENT_SESSION_SEND_RECEIPT_METHODS

function open(caller: RpcContext['caller'], requestId: string): { close: () => void } {
  const cleanups = new Map<string, () => void>()
  const controller = new AbortController()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream binds only these runtime fields.
  const runtime = {
    registerSubscriptionCleanup: (id: string, cleanup: () => void) => cleanups.set(id, cleanup),
    cleanupSubscription: (id: string) => {
      cleanups.get(id)?.()
      cleanups.delete(id)
    }
  } as unknown as RpcContext['runtime']
  void method!.handler(
    { sessionId: 'chat-1' },
    { runtime, caller, requestId, signal: controller.signal },
    () => {}
  )
  return { close: () => controller.abort() }
}

// Readers that never render a transcript (Look around, the sidebar, phones, the CLI) never open
// this stream, so admission counts only the transcripts still attached, in either order.
it('admits receipts only while a transcript on this desktop is attached', () => {
  const admissions = (): number => publishClaudeSendReceipt('chat-1', 'c1')
  expect(admissions()).toBe(0)

  const phone = open({ kind: 'paired-device', deviceId: 'phone' }, 'p')
  const cli = open({ kind: 'local-cli' }, 'c')
  expect(admissions()).toBe(0)

  const first = open({ kind: 'desktop' }, 'a')
  const second = open({ kind: 'desktop' }, 'b')
  expect(admissions()).toBe(2)
  first.close()
  expect(admissions()).toBe(1)
  second.close()
  expect(admissions()).toBe(0)

  const third = open({ kind: 'desktop' }, 'c2')
  const fourth = open({ kind: 'desktop' }, 'd')
  fourth.close()
  expect(admissions()).toBe(1)
  third.close()
  expect(admissions()).toBe(0)

  phone.close()
  cli.close()
  expect(publishClaudeSendReceipt('chat-2', 'c1')).toBe(0)
})
