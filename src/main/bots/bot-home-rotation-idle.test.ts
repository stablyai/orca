import { expect, it } from 'vitest'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

it('refuses automatic retirement in the host lane while a real turn is running', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.workingSend()
    let observed: string | null = null
    await expect(
      rig.host.close(HOST_TEST_SESSION, 'evict', (work) => {
        observed = work.state
        return work.state === 'idle'
      })
    ).rejects.toThrow()
    expect(observed).toBe('busy')
    expect((await rig.host.currentWork(HOST_TEST_SESSION)).working()).toBe(true)
    expect(rig.store.getConversation(HOST_TEST_SESSION)).not.toBeNull()
  } finally {
    await rig.dispose()
  }
})
