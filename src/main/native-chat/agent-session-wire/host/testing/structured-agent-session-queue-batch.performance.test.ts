import { expect, it } from 'vitest'
import {
  readQueuePublication,
  structuredQueueSendGate
} from '../../delivery/structured-agent-session-queued-publication'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'

// PR #55265. Moving a lease deadline must not republish unchanged queue bodies.
it.each([10, 100])('publishes zero replacements on renewal with %i queued cards', async (count) => {
  let now = HOST_TEST_NOW
  const rig = await createQueuedMessageTestRig({ now: () => now })
  try {
    await rig.workingSend()
    const { sessions } = rig.host.collaboratorsForTests()
    const journal = sessions.get(SESSION)!.journal
    for (let index = 0; index < count; index++) {
      await journal.queuedMessages.insert({
        messageId: hostTestOperationId(),
        body: hostTestMessage(`card ${index}: ${'x'.repeat(512)}`)
      })
    }
    const row = (await journal.queuedMessages.list())[0]!
    const owner = { callerKey: 'device', editId: 'edit-1' }
    await journal.queuedMessages.editLeases.acquire(owner, {
      messageId: row.messageId,
      fingerprint: row.fingerprint
    })
    const gate = structuredQueueSendGate({ store: rig.store, sessions }, SESSION, () => now)
    const original = await readQueuePublication(journal, gate)
    expect(original?.queuedMessages).toHaveLength(count)
    const revision = journal.queuedMessages.revision()
    let replacements = 0
    for (let renewal = 0; renewal < 3; renewal++) {
      now += 100
      await journal.queuedMessages.editLeases.renew(owner, row.messageId)
      if ((await readQueuePublication(journal, gate)) !== original) {
        replacements++
      }
    }
    expect(journal.queuedMessages.revision()).not.toBe(revision)
    expect(replacements).toBe(0)
    await journal.queuedMessages.update({
      messageId: row.messageId,
      expectedBodyFingerprint: row.fingerprint,
      text: 'edited'
    })
    expect(await readQueuePublication(journal, gate)).not.toBe(original)
  } finally {
    await rig.dispose()
  }
})
