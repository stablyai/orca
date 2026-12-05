import { expect, it } from 'vitest'
import { structuredAgentSessionSendSteers } from './structured-agent-session-queue-request'

it("steers only while the host runs a turn and the send doesn't queue", () => {
  // Between queued turns the chat looks busy, but the host is idle, so the send carries the pick.
  expect(structuredAgentSessionSendSteers(false, false)).toBe(false)
  expect(structuredAgentSessionSendSteers(true, true)).toBe(false)
  expect(structuredAgentSessionSendSteers(true, false)).toBe(true)
})
