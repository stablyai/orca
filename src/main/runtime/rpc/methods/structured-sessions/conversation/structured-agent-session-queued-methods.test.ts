import { expect, it } from 'vitest'
import { QueuedMessageGuideParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'

it('binds a guidance retry to one frozen card and primary turn', () => {
  const fields = {
    messageId: 'card',
    expectedRowRevision: 2,
    expectedBodyFingerprint: 'a'.repeat(64),
    expectedTurnId: 'p:s:prompt%3Am1'
  }
  const sessionId = 'session-alpha'
  const fingerprint = (expected: typeof fields) =>
    computeAgentSessionPayloadFingerprint({
      method: 'agentSession.queuedMessageGuide',
      sessionId,
      fields: expected
    })
  const envelope = {
    sessionId,
    clientOperationId: 'op',
    expectedRuntimeFence: 1,
    payloadFingerprint: fingerprint(fields)
  }
  const params = { envelope, ...fields }
  expect(QueuedMessageGuideParams.safeParse(params).success).toBe(true)
  for (const change of [
    { expectedRowRevision: 3 },
    { expectedTurnId: 'p:s:prompt%3Am2' },
    { expectedBodyFingerprint: 'b'.repeat(64) }
  ]) {
    expect(fingerprint({ ...fields, ...change })).not.toBe(envelope.payloadFingerprint)
  }
  for (const invalid of [
    { expectedRowRevision: undefined },
    { expectedBodyFingerprint: 'bad' },
    { expectedTurnId: '' },
    { interrupt: true },
    { envelope: { ...envelope, expectedRuntimeFence: null } }
  ]) {
    expect(QueuedMessageGuideParams.safeParse({ ...params, ...invalid }).success).toBe(false)
  }
})
