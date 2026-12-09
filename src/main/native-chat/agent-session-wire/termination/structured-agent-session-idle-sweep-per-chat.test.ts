import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

const MINUTE = 60_000
const CHAT = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c4100')

describe('idle shutdown per chat', () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  async function start(idleSweep: NonNullable<StructuredAgentSessionHostDeps['idleSweep']>) {
    let clock = 1_800_000_000_000
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: CHAT,
      now: () => clock,
      idleSweep: { idleMs: () => 30 * MINUTE, ...idleSweep }
    }))
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(CHAT)?.child?.phase).toBe('ready')
    )
    const running = () => !!r.host.collaboratorsForTests().sessions.get(CHAT)?.child
    const sweep = () => r.host.collaboratorsForTests().lifetime.idleSweep.tick()
    return {
      running,
      sweep,
      advance: (minutes: number) => {
        clock += minutes * MINUTE
      }
    }
  }

  it('stops a chat at the global window when the chat names none', async () => {
    const c = await start({})
    c.advance(29)
    await c.sweep()
    expect(c.running()).toBe(true)
    c.advance(2)
    await c.sweep()
    await eventually(() => expect(c.running()).toBe(false))
  })

  it('uses the window a chat names for itself', async () => {
    const c = await start({ idleMsFor: () => 5 * MINUTE })
    c.advance(6)
    await c.sweep()
    await eventually(() => expect(c.running()).toBe(false))
  })

  it('keeps a chat that names Never running however long it sits', async () => {
    const c = await start({ idleMsFor: () => null })
    c.advance(24 * 60)
    await c.sweep()
    expect(c.running()).toBe(true)
  })

  it('never stops a chat that holds open work, until it holds none', async () => {
    let holds = true
    const c = await start({ holdsOpenWork: async () => holds })
    c.advance(24 * 60)
    await c.sweep()
    expect(c.running()).toBe(true)

    holds = false
    c.advance(31)
    await c.sweep()
    await eventually(() => expect(c.running()).toBe(false))
  })
})
