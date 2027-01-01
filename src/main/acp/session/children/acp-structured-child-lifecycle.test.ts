import { expect, it, vi } from 'vitest'
import { AcpStructuredChildren } from './acp-structured-child-lifecycle'

function startingSession(exitObservedAt: number | null) {
  return {
    sessionId: 's',
    fence: 1,
    acquisitionGeneration: 'g',
    spec: { agent: 'gajae-code' },
    ended: false,
    exitObservedAt,
    closeRequested: false,
    journalClosed: null,
    lane: null,
    turns: null,
    dispose: vi.fn(),
    connection: {
      close: async () => true,
      stderrTail: () => '',
      lastCloseResult: null,
      exitStatus: null
    }
  }
}

it('keeps an observed unexpected exit of a starting session after later cleanup', async () => {
  const events: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture exercises only the starting-session cleanup path.
  const children = new AcpStructuredChildren({
    spec: { agent: 'gajae-code' },
    onEvent: (event: unknown) => events.push(event),
    now: () => 999
  } as never)
  const session = startingSession(123)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies only fields read by stopSession.
  children.sessions.set('s', session as never)
  await expect(children.stop('s', true)).resolves.toBe(true)
  expect(session.closeRequested).toBe(false)
  expect(events).toEqual([expect.objectContaining({ type: 'ended', cause: 'unexpected-exit' })])
})

it('still attributes a requested close of a starting session without an observed exit', async () => {
  const events: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture exercises only the starting-session cleanup path.
  const children = new AcpStructuredChildren({
    spec: { agent: 'gajae-code' },
    onEvent: (event: unknown) => events.push(event),
    now: () => 999
  } as never)
  const session = startingSession(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies only fields read by stopSession.
  children.sessions.set('s', session as never)
  await expect(children.stop('s', true)).resolves.toBe(true)
  expect(session.closeRequested).toBe(true)
  expect(events).toEqual([expect.objectContaining({ type: 'ended', cause: 'requested-close' })])
})
