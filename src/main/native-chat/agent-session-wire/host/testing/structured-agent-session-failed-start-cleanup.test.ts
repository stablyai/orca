import { expect, it, vi } from 'vitest'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

it('can start again when reading work failed during startup cleanup', async () => {
  const opening = Promise.withResolvers<never>()
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      open: vi.fn(adapter.open).mockImplementationOnce(() => opening.promise)
    })
  })
  try {
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    await eventually(() => expect(session.child?.phase).toBe('starting'))
    vi.spyOn(session.journal, 'readWork').mockRejectedValueOnce(
      new Error('chat reader unavailable')
    )
    opening.reject(new Error('provider startup failed'))

    await eventually(() => expect(session.child).toBeNull())
    const fence = rig.store.getConversation(SESSION)!.currentFence
    const next = await rig.workingSend({ fence })
    await rig.settleAccepted(next, 'after-restart')
    expect(session.child?.phase).toBe('ready')
  } finally {
    await rig.dispose()
  }
})
