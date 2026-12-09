import { expect, it } from 'vitest'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { editPersistedTestAgentSessionStore } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'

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

it('admits a released idle chat after reopening its real store and journal', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.host.close(HOST_TEST_SESSION, 'user-close')
    await rig.crashRestartHostFromDisk()
    await rig.host.journalReads(HOST_TEST_SESSION)
    let state: string | null = null
    await rig.host.close(HOST_TEST_SESSION, 'evict', (work) => {
      state = work.state
      return work.sessionId === HOST_TEST_SESSION && work.state === 'idle'
    })
    expect(state).toBe('idle')
    expect(rig.store.getConversation(HOST_TEST_SESSION)?.ownerObservation.claimStatus).toBe(
      'released'
    )
    await editPersistedTestAgentSessionStore(rig.root, (persisted) => {
      persisted.records[HOST_TEST_SESSION].lease.unreconciled = true
      persisted.records[HOST_TEST_SESSION].lease.handoffStage = 'recovering'
    })
    await rig.crashRestartHostFromDisk()
    await rig.host.journalReads(HOST_TEST_SESSION)
    await expect(
      rig.host.close(HOST_TEST_SESSION, 'evict', (work) => {
        state = work.state
        return work.state === 'idle'
      })
    ).rejects.toThrow()
    expect(state).toBe('unknown')
  } finally {
    await rig.dispose()
  }
})
