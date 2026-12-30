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
      rig.host.close(HOST_TEST_SESSION, 'evict', {
        admit: (work) => {
          observed = work.state
          return work.state === 'idle'
        }
      })
    ).rejects.toThrow()
    expect(observed).toBe('busy')
    expect((await rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(true)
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
    await rig.host.close(HOST_TEST_SESSION, 'evict', {
      admit: (work) => {
        state = work.state
        return work.sessionId === HOST_TEST_SESSION && work.state === 'idle'
      }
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
      rig.host.close(HOST_TEST_SESSION, 'evict', {
        admit: (work) => {
          state = work.state
          return work.state === 'idle'
        }
      })
    ).rejects.toThrow()
    expect(state).toBe('unknown')
  } finally {
    await rig.dispose()
  }
})

it('refuses a stale summary cursor in the final idle-close lane even after new work has settled', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.host.close(HOST_TEST_SESSION, 'user-close')
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    const before = journal.cursor()
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'new-prose' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'A newer decision.' }] },
      {
        fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        turnScope: { kind: 'thread' }
      }
    )
    let state: string | null = null
    await expect(
      rig.host.close(HOST_TEST_SESSION, 'evict', {
        admit: (work) => {
          state = work.state
          return (
            work.state === 'idle' &&
            work.cursor?.epoch === before.epoch &&
            work.cursor.sequence === before.sequence
          )
        }
      })
    ).rejects.toThrow()
    expect(state).toBe('idle')
    const after = journal.cursor()
    expect(after.sequence).toBeGreaterThan(before.sequence)
    await rig.host.close(HOST_TEST_SESSION, 'evict', {
      admit: (work) =>
        work.state === 'idle' &&
        work.cursor?.epoch === after.epoch &&
        work.cursor.sequence === after.sequence
    })
  } finally {
    await rig.dispose()
  }
})
