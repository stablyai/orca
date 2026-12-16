import { expect, it, vi } from 'vitest'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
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
import { projectQueuedImageCardPublication } from '../../../../runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-queued-image-capability'

// PR #55265. Moving a lease deadline must not republish unchanged queue bodies.
it.each([51, 510])(
  'reuses image previews and publishes zero replacements on renewal with %i queued cards',
  async (count) => {
    let now = HOST_TEST_NOW
    const rig = await createQueuedMessageTestRig({ now: () => now })
    try {
      await rig.workingSend()
      const { sessions } = rig.host.collaboratorsForTests()
      const journal = sessions.get(SESSION)!.journal
      for (let index = 0; index < count; index++) {
        await journal.queuedMessages.insert({
          messageId: hostTestOperationId(),
          body: {
            ...hostTestMessage('Check the attached example.'),
            blocks: [{ type: 'image-ref', path: '/fixture/sample.png' }]
          }
        })
      }
      const row = (await journal.queuedMessages.list())[0]!
      const owner = { callerKey: 'device', editId: 'edit-1' }
      const gate = structuredQueueSendGate({ store: rig.store, sessions }, SESSION, () => now)
      const legacy = { clientKind: 'mobile' as const, clientCapabilities: [] }
      const before = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      await journal.queuedMessages.editLeases.acquire(owner, {
        messageId: row.messageId,
        fingerprint: row.fingerprint
      })
      const original = await readQueuePublication(journal, gate)
      expect(original?.queuedMessages).toHaveLength(count)
      const editing = projectQueuedImageCardPublication(original!, legacy)
      expect(editing.queuedMessages[0]?.batchBlock).toBe('editing')
      expect(
        editing.queuedMessages.filter(
          (card, index) => card.body !== before.queuedMessages[index]?.body
        )
      ).toHaveLength(0)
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
      await journal.queuedMessages.editLeases.release(owner, row.messageId)
      const released = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      expect(released.queuedMessages).toBe(before.queuedMessages)
      await journal.queuedMessages.update({
        messageId: row.messageId,
        expectedBodyFingerprint: row.fingerprint,
        text: 'edited'
      })
      const edited = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      expect(edited.queuedMessages[0]?.body).not.toBe(before.queuedMessages[0]?.body)
    } finally {
      await rig.dispose()
    }
  }
)

it.each([2, 51])(
  'dispatches %i live sources in one submission and does no work on replay',
  async (count) => {
    const rig = await createQueuedMessageTestRig()
    try {
      await openBatchTurn(rig)
      const journal = rig.journal()
      const messageIds = Array.from({ length: count }, () => hostTestOperationId())
      for (const messageId of messageIds) {
        await journal.queuedMessages.insert({
          messageId,
          body: hostTestMessage(messageId),
          deliveryMode: 'queue',
          unattended: false
        })
      }
      const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
      if (!page.ok) {
        throw new Error('history refused')
      }
      const id = hostTestOperationId()
      const request = batchRequest(
        rig,
        {
          liveTurnId: 'running-turn',
          revision: page.page.queuedMessages![0]!.batchRevision!,
          messageIds
        },
        id
      )
      const writes = vi.spyOn(journal, 'write')
      rig.dispatch.mockClear()
      rig.cancelTurn.mockClear()
      rig.interruptTurn.mockClear()
      const counts = async () => {
        const events = await withTestAgentSessionDatabase(rig.root, (db) =>
          db
            .prepare(`
        SELECT json_array_length(e.changes_json,'$.cards') AS sources
        FROM journal_events e JOIN journal_submission_attempts a
        ON a.session_id=e.session_id AND a.epoch=e.epoch AND a.attempt_sequence=e.sequence
        WHERE a.message_id=?`)
            .all(id)
        )
        return [
          writes.mock.calls.filter(([op]) => op.kind === 'queue-batch').length,
          events.length,
          rig.dispatch.mock.calls.length,
          rig.cancelTurn.mock.calls.length + rig.interruptTurn.mock.calls.length,
          events.reduce((sum, row) => sum + Number(row.sources), 0)
        ]
      }
      expect(await request()).toMatchObject({ ok: true, replayed: false })
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
      await rig.settleAccepted(id, 'batch')
      const first = await counts()
      expect(first).toEqual([1, 1, 1, 0, count])
      expect(await request()).toMatchObject({ ok: true, replayed: true })
      expect((await counts()).map((n, i) => n - first[i]!)).toEqual([0, 0, 0, 0, 0])
    } finally {
      await rig.dispose()
    }
  }
)
