import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeBotModelChat } from './bot-model-chat-write'
import {
  createRestTestRig,
  foundRestTestChat,
  REST_TEST_CALLER as CALLER,
  type RestTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

let rig: RestTestRig
// Still the bot's chat, so nothing here stops a write.
const OPEN = { refusal: () => null }

beforeEach(async () => {
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
})

afterEach(async () => {
  await rig.dispose()
})

async function restChat(): Promise<void> {
  await foundRestTestChat(rig)
  await vi.waitFor(async () => {
    await rig.host.releaseIdleSession(SESSION, true)
    expect(rig.host.agentRunning(SESSION)).toBe(false)
    expect(rig.store.getRecord(SESSION)?.lease.claimStatus).toBe('released')
  })
}

describe('writeBotModelChat', () => {
  it('saves a resting chat’s model on its record without starting it, and takes back exactly what it had', async () => {
    await restChat()
    const before = rig.store.getRecord(SESSION)?.options ?? {}
    expect(before).not.toHaveProperty('effort')
    const acquired = rig.adapter.acquire.mock.calls.length
    const moved = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({
        model: 'gpt-6.1-terra',
        effort: 'high'
      }),
      OPEN
    )
    expect(moved).toEqual({
      outcome: 'updated',
      previous: { model: before.model ?? null, effort: null },
      current: { model: 'gpt-6.1-terra', effort: 'high' }
    })
    expect(rig.store.getRecord(SESSION)?.options).toEqual({
      ...before,
      model: 'gpt-6.1-terra',
      effort: 'high'
    })

    // Back to what it held: a value it had none of goes away rather than becoming a default.
    const restored = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({
        model: before.model ?? null,
        effort: before.effort ?? null
      }),
      { ...OPEN, expected: { model: 'gpt-6.1-terra', effort: 'high' } }
    )
    expect(restored.outcome).toBe('updated')
    expect(rig.store.getRecord(SESSION)?.options ?? {}).toEqual(before)
    expect(rig.adapter.acquire.mock.calls.length).toBe(acquired)
    expect(rig.host.agentRunning(SESSION)).toBe(false)
  })

  it('gives a running chat its picks for its next turn, and leaves it untouched when a value can only be cleared at rest', async () => {
    await foundRestTestChat(rig)
    expect(rig.host.agentRunning(SESSION)).toBe(true)
    const picked = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({
        model: 'gpt-6.1-terra',
        effort: 'high'
      }),
      OPEN
    )
    expect(picked).toMatchObject({ outcome: 'updated' })
    const after = rig.store.getRecord(SESSION)?.options
    expect(after).toMatchObject({ model: 'gpt-6.1-terra', effort: 'high' })

    const pending = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({
        model: 'gpt-5.4',
        effort: null
      }),
      OPEN
    )
    expect(pending.outcome).toBe('pending-live')
    expect(rig.store.getRecord(SESSION)?.options).toEqual(after)

    // A restore waits for rest too, where its check and its write are one step of the chat's lane.
    const restore = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({ model: 'gpt-5.4', effort: 'low' }),
      { ...OPEN, expected: { model: 'gpt-6.1-terra', effort: 'high' } }
    )
    expect(restore.outcome).toBe('pending-live')
    expect(rig.store.getRecord(SESSION)?.options).toEqual(after)
  })

  it('leaves a chat that became a worker since the plan untouched, deciding in its own lane', async () => {
    await restChat()
    const before = rig.store.getRecord(SESSION)?.options
    const written = await writeBotModelChat(
      rig.host,
      CALLER,
      SESSION,
      () => ({ model: 'gpt-6.1-terra', effort: 'high' }),
      { refusal: () => 'It is a Dispatch’s worker now.' }
    )
    expect(written.outcome).toBe('refused')
    expect(rig.store.getRecord(SESSION)?.options).toEqual(before)
  })
})
