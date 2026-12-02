import { expect, it, vi } from 'vitest'
import { createTestParams } from './testing/structured-agent-session-create.test-fixture'
import {
  REST_TEST_CALLER,
  createRestTestRig,
  restTestSend
} from './testing/structured-agent-session-rest-test-rig.test-fixture'

it('arms lease and idle timers only while chat work needs them', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const rig = await createRestTestRig()
    try {
      // Usage-limit continuation owns the one remaining host interval.
      expect(vi.getTimerCount()).toBe(1)
      const created = await rig.host.create(REST_TEST_CALLER, createTestParams())
      if (!created.ok) {
        throw new Error(`chat creation refused: ${created.refusal.code}`)
      }
      expect(vi.getTimerCount()).toBe(2)
      const { sessionId } = created.value
      await rig.host.releaseIdleSession(sessionId, true)
      expect(rig.host.hasSession(sessionId)).toBe(false)
      expect(rig.store.getConversation(sessionId)?.sessionId).toBe(sessionId)
      expect(vi.getTimerCount()).toBe(1)
      await expect(
        rig.host.send(REST_TEST_CALLER, restTestSend('Start the agent', created.fence))
      ).resolves.toMatchObject({ ok: true })
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(3))
    } finally {
      await rig.dispose()
    }
  } finally {
    vi.useRealTimers()
  }
})
